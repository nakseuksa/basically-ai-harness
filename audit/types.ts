export type AuditEventType = "syscall" | "aux" | "security" | "mm" | "route";

export interface ToolAuditEvent {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly result: string;
  readonly isError?: boolean;
  readonly toolCallId?: string;
  readonly durationMs?: number;
}

export interface AuditAuxEvent {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly result: string;
  readonly isError?: boolean;
}

export interface TurnAuditRecord {
  readonly index: number;
  readonly outcome: "tool_calls" | "answer";
  readonly toolEvents: ToolAuditEvent[];
  readonly contextSize: number;
  readonly contextTrimmed: boolean;
  readonly compacted?: boolean;
}

export interface SecurityAuditRecord {
  readonly timestamp: number;
  readonly taskId: string;
  readonly traceId: string;
  readonly decision: "deny" | "redact";
  readonly toolName: string;
  readonly reason: string;
  readonly capability?: string;
}

export interface MmAuditRecord {
  readonly timestamp: number;
  readonly taskId: string;
  readonly traceId: string;
  readonly action: "truncate" | "compact" | "trim";
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly details?: string;
}

export interface RouteAuditRecord {
  readonly timestamp: number;
  readonly taskId: string;
  readonly traceId: string;
  readonly requestedRef: string;
  readonly canonicalModelId: string;
  readonly providerId: string;
  readonly wireModelId: string;
  readonly warningCount: number;
}

/**
 * First-match-wins audit filter rule (inspired by Linux kernel/auditfilter.c).
 */
export interface AuditRule {
  readonly eventType?: AuditEventType;
  readonly toolName?: string;
  readonly action: "ALWAYS" | "NEVER";
}

export interface AuditContextOptions {
  traceId?: string;
  taskId?: string;
  parent?: AuditContextHandle | null;
  enabled?: boolean;
  rules?: readonly AuditRule[];
}

export interface AuditContextHandle {
  readonly traceId: string;
  readonly taskId: string;
  readonly parentTaskId: string | null;
}
