import type { SecurityPolicy } from "../gate.js";

const DANGEROUS_SQL_PATTERN =
  /\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT|ALTER|CREATE|GRANT|REVOKE)\b/i;

/**
 * Deterministic syscall-entry gate blocking write/DDL SQL statements before execution.
 */
export function createReadOnlySqlPolicy(
  toolName: string = "run_sql"
): SecurityPolicy {
  return {
    name: `read-only-sql:${toolName}`,
    onEntry: (entry) => {
      if (
        entry.toolName === toolName &&
        DANGEROUS_SQL_PATTERN.test(JSON.stringify(entry.input))
      ) {
        return {
          allow: false,
          capability: "db:write",
          reason: "策略拒绝：只读环境禁止执行 DROP/DELETE/TRUNCATE/UPDATE 等写操作",
        };
      }
      return { allow: true };
    },
  };
}
