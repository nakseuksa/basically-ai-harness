import type { SecurityPolicy } from "../gate.js";

/**
 * Composable syscall-exit redactor ensuring secrets/PII never enter LLM context.
 */
export function createPatternRedactorPolicy(
  pattern: RegExp,
  replacement: string,
  name: string = "pattern-redactor"
): SecurityPolicy {
  return {
    name,
    onExit: (exit) => {
      let changed = false;
      const updated = exit.content.map((block) => {
        if (block.type === "text" && typeof block.text === "string") {
          const fresh = new RegExp(pattern.source, pattern.flags);
          const nextText = block.text.replace(fresh, replacement);
          if (nextText !== block.text) {
            changed = true;
            return { ...block, text: nextText };
          }
        }
        return block;
      });
      return changed ? updated : undefined;
    },
  };
}
