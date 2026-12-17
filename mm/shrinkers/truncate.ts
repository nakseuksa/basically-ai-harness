import { truncateHeadTail } from "../../lib/text.js";
import type { SyscallContentBlock } from "../../security/index.js";
import { DEFAULT_MAX_TOOL_OUTPUT_CHARS } from "../address-space.js";

/**
 * Lowest-cost shrinker (seeks = 1): head-and-tail truncation of oversized tool outputs.
 */
export function truncateToolContent(
  content: readonly SyscallContentBlock[],
  maxChars: number = DEFAULT_MAX_TOOL_OUTPUT_CHARS
): { content: readonly SyscallContentBlock[]; changed: boolean } {
  if (maxChars <= 0) {
    return { content, changed: false };
  }

  let changed = false;
  const updated = content.map((block) => {
    if (
      block.type === "text" &&
      typeof block.text === "string" &&
      block.text.length > maxChars
    ) {
      changed = true;
      return { ...block, text: truncateHeadTail(block.text, maxChars) };
    }
    return block;
  });

  return changed ? { content: updated, changed: true } : { content, changed: false };
}
