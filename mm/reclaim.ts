import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AuditContext } from "../audit/index.js";
import type { SyscallContentBlock } from "../security/index.js";
import type { ContextAddressSpace } from "./address-space.js";
import { createCompactionShrinker } from "./shrinkers/compaction.js";
import { truncateToolContent } from "./shrinkers/truncate.js";
import { createWindowTrimShrinker } from "./shrinkers/window.js";
import type { ContextShrinker, ShrinkOutcome, SummarizerFn } from "./types.js";

export interface ReclaimEngineOptions {
  readonly addressSpace: ContextAddressSpace;
  readonly shrinkers?: readonly ContextShrinker[];
  readonly summarizer?: SummarizerFn;
  readonly onCompact?: () => void;
  readonly onTrim?: () => void;
}

/**
 * PFRA-inspired context reclaim engine coordinating registered Shrinkers
 * ordered by reconstruction cost (seeks) across compact and trim phases.
 */
export class ReclaimEngine {
  readonly addressSpace: ContextAddressSpace;
  private readonly shrinkers: ContextShrinker[] = [];

  constructor(options: ReclaimEngineOptions) {
    this.addressSpace = options.addressSpace;

    if (options.shrinkers) {
      for (const s of options.shrinkers) {
        this.registerShrinker(s);
      }
    } else {
      const wm = this.addressSpace.watermarks;
      if (
        wm.compactionTriggerMessages !== undefined &&
        wm.compactionKeepRecent !== undefined
      ) {
        this.registerShrinker(
          createCompactionShrinker({
            triggerMessages: wm.compactionTriggerMessages,
            keepRecentMessages: wm.compactionKeepRecent,
            summarizer: options.summarizer,
            onCompact: () => {
              this.addressSpace.recordCompaction();
              options.onCompact?.();
            },
          })
        );
      }
      this.registerShrinker(
        createWindowTrimShrinker({
          maxMessages: wm.maxContextMessages,
          onTrim: () => {
            this.addressSpace.recordTrim();
            options.onTrim?.();
          },
        })
      );
    }
  }

  registerShrinker(shrinker: ContextShrinker): void {
    this.shrinkers.push(shrinker);
    this.shrinkers.sort((a, b) => a.seeks - b.seeks);
  }

  listShrinkers(): readonly ContextShrinker[] {
    return [...this.shrinkers];
  }

  truncateOutput(
    content: readonly SyscallContentBlock[],
    audit?: AuditContext
  ): { content: readonly SyscallContentBlock[]; changed: boolean } {
    const res = truncateToolContent(
      content,
      this.addressSpace.watermarks.maxToolOutputChars
    );
    if (res.changed) {
      audit?.recordMm({
        action: "truncate",
        beforeCount: content.length,
        afterCount: res.content.length,
        details: `Truncated tool output to ${this.addressSpace.watermarks.maxToolOutputChars} chars`,
      });
    }
    return res;
  }

  async runPhase(
    phase: "compact" | "trim",
    messages: AgentMessage[],
    audit?: AuditContext
  ): Promise<ShrinkOutcome> {
    let current = messages;
    let changed = false;
    let lastAction: "compact" | "trim" | undefined;

    for (const shrinker of this.shrinkers) {
      if (shrinker.phase !== phase) continue;
      const out = await shrinker.shrink(current, audit);
      if (out.changed) {
        current = out.messages;
        changed = true;
        lastAction = out.action ?? phase;
      }
    }

    return { messages: current, changed, action: lastAction };
  }
}
