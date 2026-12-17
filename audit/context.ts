import crypto from "node:crypto";
import type {
  AuditAuxEvent,
  AuditContextHandle,
  AuditContextOptions,
  AuditEventType,
  AuditRule,
  MmAuditRecord,
  RouteAuditRecord,
  SecurityAuditRecord,
  ToolAuditEvent,
  TurnAuditRecord,
} from "./types.js";

interface PendingSyscall {
  toolName: string;
  args: Record<string, unknown>;
  startedAt: number;
}

/**
 * Orthogonal per-task AuditContext (inspired by Linux struct audit_context):
 * - Inherits immutable traceId (analogous to loginuid) across forked child tasks.
 * - Links nested parent/child audit contexts.
 * - Attaches auxiliary events (e.g., harness_auto_login) directly to their originating
 *   toolCallId so causal trace ordering is preserved structurally (AUD-014).
 */
export class AuditContext implements AuditContextHandle {
  readonly traceId: string;
  readonly taskId: string;
  readonly parentTaskId: string | null;
  readonly parent: AuditContext | null;
  readonly children: AuditContext[] = [];

  private enabled: boolean;
  private readonly rules: readonly AuditRule[];

  private readonly turns: TurnAuditRecord[] = [];
  private readonly securityEvents: SecurityAuditRecord[] = [];
  private readonly mmEvents: MmAuditRecord[] = [];
  private readonly routeEvents: RouteAuditRecord[] = [];

  private currentToolEvents: ToolAuditEvent[] = [];
  private readonly pendingSyscalls = new Map<string, PendingSyscall>();
  private readonly pendingAuxByCallId = new Map<string, AuditAuxEvent[]>();
  private turnContextSize = 0;
  private turnTrimmed = false;
  private turnCompacted = false;

  constructor(options: AuditContextOptions = {}) {
    this.parent = options.parent instanceof AuditContext ? options.parent : null;
    this.traceId =
      options.traceId ?? this.parent?.traceId ?? `trace-${crypto.randomUUID().slice(0, 8)}`;
    this.taskId = options.taskId ?? `task-${crypto.randomUUID().slice(0, 8)}`;
    this.parentTaskId = options.parent?.taskId ?? null;
    this.enabled = options.enabled ?? true;
    this.rules = options.rules ?? [];
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  shouldRecord(eventType: AuditEventType, toolName?: string): boolean {
    if (!this.enabled) return false;
    for (const rule of this.rules) {
      if (rule.eventType !== undefined && rule.eventType !== eventType) {
        continue;
      }
      if (rule.toolName !== undefined && rule.toolName !== toolName) {
        continue;
      }
      return rule.action === "ALWAYS";
    }
    return true;
  }

  forkChild(childTaskId: string): AuditContext {
    const child = new AuditContext({
      traceId: this.traceId,
      taskId: childTaskId,
      parent: this,
      enabled: this.enabled,
      rules: this.rules,
    });
    this.children.push(child);
    return child;
  }

  beginTurn(initialContextSize: number = 0): void {
    this.currentToolEvents = [];
    this.pendingSyscalls.clear();
    this.pendingAuxByCallId.clear();
    this.turnContextSize = initialContextSize;
    this.turnTrimmed = false;
    this.turnCompacted = false;
  }

  setContextSize(size: number): void {
    this.turnContextSize = size;
  }

  markTrimmed(): void {
    this.turnTrimmed = true;
  }

  markCompacted(): void {
    this.turnCompacted = true;
  }

  beginSyscall(
    toolCallId: string,
    toolName: string,
    args: Record<string, unknown>
  ): void {
    if (!this.shouldRecord("syscall", toolName)) return;
    this.pendingSyscalls.set(toolCallId, {
      toolName,
      args,
      startedAt: Date.now(),
    });
  }

  /**
   * Attach an auxiliary event (e.g., harness_auto_login) to the originating syscall.
   * If endSyscall has not fired yet, it is buffered and flushed immediately after
   * the primary syscall record; if already ended, it is appended immediately after.
   */
  recordAux(toolCallId: string, aux: AuditAuxEvent): void {
    if (!this.shouldRecord("aux", aux.tool)) return;
    if (this.pendingSyscalls.has(toolCallId)) {
      const list = this.pendingAuxByCallId.get(toolCallId) ?? [];
      list.push(aux);
      this.pendingAuxByCallId.set(toolCallId, list);
      return;
    }
    this.currentToolEvents.push({
      tool: aux.tool,
      args: aux.args,
      result: aux.result,
      isError: aux.isError,
    });
  }

  endSyscall(
    toolCallId: string,
    toolName: string,
    result: string,
    isError: boolean = false
  ): void {
    const pending = this.pendingSyscalls.get(toolCallId);
    this.pendingSyscalls.delete(toolCallId);

    if (this.shouldRecord("syscall", toolName)) {
      this.currentToolEvents.push({
        tool: toolName,
        args: pending?.args ?? {},
        result,
        isError,
        toolCallId,
        durationMs: pending ? Date.now() - pending.startedAt : undefined,
      });
    }

    const auxList = this.pendingAuxByCallId.get(toolCallId);
    if (auxList) {
      this.pendingAuxByCallId.delete(toolCallId);
      for (const aux of auxList) {
        this.currentToolEvents.push({
          tool: aux.tool,
          args: aux.args,
          result: aux.result,
          isError: aux.isError,
        });
      }
    }
  }

  endTurn(options?: { skip?: boolean }): TurnAuditRecord | null {
    if (options?.skip) {
      return null;
    }
    const record: TurnAuditRecord = {
      index: this.turns.length + 1,
      outcome: this.currentToolEvents.length > 0 ? "tool_calls" : "answer",
      toolEvents: [...this.currentToolEvents],
      contextSize: this.turnContextSize,
      contextTrimmed: this.turnTrimmed,
      compacted: this.turnCompacted || undefined,
    };
    this.turns.push(record);
    return record;
  }

  recordSecurity(
    entry: Omit<SecurityAuditRecord, "timestamp" | "taskId" | "traceId">
  ): void {
    if (!this.shouldRecord("security", entry.toolName)) return;
    this.securityEvents.push({
      ...entry,
      timestamp: Date.now(),
      taskId: this.taskId,
      traceId: this.traceId,
    });
  }

  recordMm(entry: Omit<MmAuditRecord, "timestamp" | "taskId" | "traceId">): void {
    if (!this.shouldRecord("mm")) return;
    this.mmEvents.push({
      ...entry,
      timestamp: Date.now(),
      taskId: this.taskId,
      traceId: this.traceId,
    });
  }

  recordRoute(
    entry: Omit<RouteAuditRecord, "timestamp" | "taskId" | "traceId">
  ): void {
    if (!this.shouldRecord("route")) return;
    this.routeEvents.push({
      ...entry,
      timestamp: Date.now(),
      taskId: this.taskId,
      traceId: this.traceId,
    });
  }

  getTurns(): readonly TurnAuditRecord[] {
    return [...this.turns];
  }

  getCurrentToolCount(): number {
    return this.currentToolEvents.length;
  }

  getSecurityEvents(): readonly SecurityAuditRecord[] {
    return [...this.securityEvents];
  }

  getMmEvents(): readonly MmAuditRecord[] {
    return [...this.mmEvents];
  }

  getRouteEvents(): readonly RouteAuditRecord[] {
    return [...this.routeEvents];
  }
}
