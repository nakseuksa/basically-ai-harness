import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  alignStartToToolPairBoundary,
  DEFAULT_MAX_CONTEXT_MESSAGES,
  findAnchorIndex,
} from "../address-space.js";
import type { ContextShrinker } from "../types.js";

export interface WindowTrimShrinkerOptions {
  readonly maxMessages?: number;
  readonly onTrim?: () => void;
}

/**
 * Last-resort sliding-window shrinker (seeks = 4): drops oldest non-pinned messages
 * while strictly preserving the anchored user task (AUD-004) and atomic parallel tool pairs (AUD-005).
 */
export function createWindowTrimShrinker(
  options: WindowTrimShrinkerOptions = {}
): ContextShrinker {
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_CONTEXT_MESSAGES;

  return {
    name: "window-trim-shrinker",
    seeks: 4,
    phase: "trim",
    shrink: (messages, audit) => {
      if (messages.length <= maxMessages || maxMessages < 2) {
        return { messages, changed: false };
      }

      const anchorIdx = findAnchorIndex(messages);
      const naturalStart = messages.length - maxMessages;

      let trimmed: AgentMessage[];
      if (naturalStart <= anchorIdx) {
        const sliceStart = alignStartToToolPairBoundary(messages, naturalStart, 0);
        if (sliceStart === 0) {
          return { messages, changed: false };
        }
        trimmed = messages.slice(sliceStart);
      } else {
        const anchor = messages[anchorIdx]!;
        const sliceStart = alignStartToToolPairBoundary(
          messages,
          messages.length - (maxMessages - 1),
          anchorIdx + 1
        );
        trimmed = [anchor, ...messages.slice(sliceStart)];
      }

      if (trimmed.length >= messages.length) {
        return { messages, changed: false };
      }

      options.onTrim?.();
      audit?.markTrimmed();
      audit?.recordMm({
        action: "trim",
        beforeCount: messages.length,
        afterCount: trimmed.length,
      });
      return { messages: trimmed, changed: true, action: "trim" };
    },
  };
}
