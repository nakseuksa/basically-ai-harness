import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

/**
 * v06 可复用 Pi SDK 生命周期扩展集合：
 *  1. createReadOnlySqlGateExtension : `tool_call` 权限门禁，确定性阻断 DROP/DELETE/TRUNCATE/UPDATE
 *  2. createPatternRedactorExtension : `tool_result` 敏感信息脱敏管道，密钥/隐私绝不进入 LLM 上下文
 */
export function createReadOnlySqlGateExtension(
  toolName: string = "run_sql"
): ExtensionFactory {
  const dangerous = /\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT|ALTER|CREATE|GRANT|REVOKE)\b/i;
  return (pi) => {
    pi.on("tool_call", (event) => {
      if (event.toolName === toolName && dangerous.test(JSON.stringify(event.input))) {
        return {
          block: true,
          reason: "策略拒绝：只读环境禁止执行 DROP/DELETE/TRUNCATE/UPDATE 等写操作",
        };
      }
      return undefined;
    });
  };
}

export function createPatternRedactorExtension(
  pattern: RegExp,
  replacement: string
): ExtensionFactory {
  return (pi) => {
    pi.on("tool_result", (event) => {
      return {
        content: event.content.map((block) =>
          block.type === "text"
            ? { ...block, text: block.text.replace(pattern, replacement) }
            : block
        ),
      };
    });
  };
}
