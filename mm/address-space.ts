import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import type { MemoryWatermarks, MessagePageRole } from "./types.js";

export const DEFAULT_SYSTEM_PROMPT = `You are a helpful assistant with access to tools.
Use tools whenever they help you give a more accurate answer.
When you have enough information, respond directly and concisely.`;

export const DEFAULT_MAX_CONTEXT_MESSAGES = 20;
export const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 8_000;
export const SUMMARY_PREFIX = "[Context Summary";

export function getUserMessageText(msg: AgentMessage): string {
  if (msg.role !== "user") return "";
  return typeof msg.content === "string" ? msg.content : contentText(msg.content);
}

export function isSummaryUserMessage(msg: AgentMessage): boolean {
  return msg.role === "user" && getUserMessageText(msg).startsWith(SUMMARY_PREFIX);
}

/**
 * AUD-004: Anchor the latest non-summary real user message as VM_LOCKED / PINNED
 * so multi-turn trimming never drops the active task.
 */
export function findAnchorIndex(messages: readonly AgentMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === "user" && !isSummaryUserMessage(m)) {
      return i;
    }
  }
  return 0;
}

/**
 * AUD-005: Backward alignment to atomic tool-call/toolResult compound group boundary.
 * When a cut falls inside toolResults, step backward to the owning assistant(toolCalls)
 * so the latest parallel tool turn is preserved intact instead of producing orphan toolResults
 * or emptying the window. Only skips forward on malformed leading orphan data.
 */
export function alignStartToToolPairBoundary(
  messages: readonly AgentMessage[],
  startIndex: number,
  minIndex: number
): number {
  let idx = Math.max(minIndex, startIndex);
  if (idx >= messages.length || messages[idx]?.role !== "toolResult") {
    return idx;
  }

  let back = idx - 1;
  while (back >= minIndex && messages[back]?.role === "toolResult") {
    back--;
  }
  if (back >= minIndex && messages[back]?.role === "assistant") {
    return back;
  }

  while (idx < messages.length && messages[idx]?.role === "toolResult") {
    idx++;
  }
  return idx;
}

export function classifyMessagePage(
  messages: readonly AgentMessage[],
  index: number
): MessagePageRole {
  if (index < 0 || index >= messages.length) {
    return "RECLAIMABLE";
  }
  if (index === findAnchorIndex(messages)) {
    return "PINNED";
  }
  const msg = messages[index]!;
  if (msg.role === "toolResult") {
    return "ATOMIC_GROUP";
  }
  if (
    msg.role === "assistant" &&
    index + 1 < messages.length &&
    messages[index + 1]?.role === "toolResult"
  ) {
    return "ATOMIC_GROUP";
  }
  return "RECLAIMABLE";
}

export interface ContextAddressSpaceOptions {
  systemPrompt?: string;
  maxContextMessages?: number;
  maxToolOutputChars?: number;
  compactionTriggerMessages?: number;
  compactionKeepRecent?: number;
  contextWindowTokens?: number;
  supportsMidSystemMessage?: boolean;
}

/**
 * Per-task virtual context address space (analogous to Linux mm_struct).
 * Tracks memory watermarks, resident window counts, and isolated child cloning.
 */
export class ContextAddressSpace {
  readonly systemPrompt: string;
  readonly watermarks: MemoryWatermarks;
  readonly supportsMidSystemMessage: boolean;

  private residentCount = 0;
  private trimCount = 0;
  private compactionCount = 0;

  constructor(options: ContextAddressSpaceOptions = {}) {
    this.systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
    this.watermarks = {
      maxContextMessages:
        options.maxContextMessages ?? DEFAULT_MAX_CONTEXT_MESSAGES,
      maxToolOutputChars:
        options.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS,
      compactionTriggerMessages: options.compactionTriggerMessages,
      compactionKeepRecent: options.compactionKeepRecent,
      contextWindowTokens: options.contextWindowTokens,
    };
    this.supportsMidSystemMessage = options.supportsMidSystemMessage ?? false;
  }

  recordResidentSize(count: number): void {
    this.residentCount = count;
  }

  recordTrim(): void {
    this.trimCount += 1;
  }

  recordCompaction(): void {
    this.compactionCount += 1;
  }

  getStats(): {
    residentCount: number;
    trimCount: number;
    compactionCount: number;
    watermarks: MemoryWatermarks;
  } {
    return {
      residentCount: this.residentCount,
      trimCount: this.trimCount,
      compactionCount: this.compactionCount,
      watermarks: { ...this.watermarks },
    };
  }

  /**
   * Clone an isolated address space for a child task (analogous to copy_mm without CLONE_VM).
   */
  cloneIsolated(overrides: ContextAddressSpaceOptions = {}): ContextAddressSpace {
    return new ContextAddressSpace({
      systemPrompt: overrides.systemPrompt ?? this.systemPrompt,
      maxContextMessages:
        overrides.maxContextMessages ?? this.watermarks.maxContextMessages,
      maxToolOutputChars:
        overrides.maxToolOutputChars ?? this.watermarks.maxToolOutputChars,
      compactionTriggerMessages:
        overrides.compactionTriggerMessages ??
        this.watermarks.compactionTriggerMessages,
      compactionKeepRecent:
        overrides.compactionKeepRecent ?? this.watermarks.compactionKeepRecent,
      contextWindowTokens:
        overrides.contextWindowTokens ?? this.watermarks.contextWindowTokens,
      supportsMidSystemMessage:
        overrides.supportsMidSystemMessage ?? this.supportsMidSystemMessage,
    });
  }
}
