import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AuditContext } from "../audit/index.js";

export type MessagePageRole = "PINNED" | "ATOMIC_GROUP" | "RECLAIMABLE";

export type SummarizerFn = (middle: AgentMessage[]) => Promise<string> | string;

export interface MemoryWatermarks {
  readonly maxContextMessages: number;
  readonly maxToolOutputChars: number;
  readonly compactionTriggerMessages?: number;
  readonly compactionKeepRecent?: number;
  readonly contextWindowTokens?: number;
}

export interface ShrinkOutcome {
  readonly messages: AgentMessage[];
  readonly changed: boolean;
  readonly action?: "compact" | "trim";
}

export interface ContextShrinker {
  readonly name: string;
  /** Relative reconstruction/information-loss cost (analogous to Linux shrinker->seeks). */
  readonly seeks: number;
  readonly phase: "compact" | "trim";
  shrink(
    messages: AgentMessage[],
    audit?: AuditContext
  ): Promise<ShrinkOutcome> | ShrinkOutcome;
}
