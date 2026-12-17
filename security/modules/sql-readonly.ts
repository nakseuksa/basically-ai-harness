import type { SecurityPolicy } from "../gate.js";

const ALLOWED_LEADING_KEYWORDS = new Set([
  "SELECT",
  "WITH",
  "SHOW",
  "DESCRIBE",
  "DESC",
  "EXPLAIN",
  "VALUES",
]);

const FORBIDDEN_KEYWORDS = new Set([
  "DROP",
  "DELETE",
  "TRUNCATE",
  "UPDATE",
  "INSERT",
  "REPLACE",
  "MERGE",
  "UPSERT",
  "ALTER",
  "CREATE",
  "GRANT",
  "REVOKE",
  "ATTACH",
  "DETACH",
  "PRAGMA",
  "COPY",
  "CALL",
  "EXEC",
  "EXECUTE",
  "DO",
  "VACUUM",
  "REINDEX",
  "ANALYZE",
  "ANALYSE",
  "LOCK",
  "UNLOCK",
  "RENAME",
  "SET",
  "LOAD",
  "IMPORT",
  "PREPARE",
  "DEALLOCATE",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE",
  "HANDLER",
  "INTO",
  "OUTFILE",
  "DUMPFILE",
  "LOAD_EXTENSION",
  "PG_TERMINATE_BACKEND",
  "PG_CANCEL_BACKEND",
  "PG_READ_FILE",
  "PG_WRITE_FILE",
  "PG_LS_DIR",
  "LO_IMPORT",
  "LO_EXPORT",
  "NEXTVAL",
  "SETVAL",
]);

const FORBIDDEN_FUNCTIONS = new Set([
  "LOAD_EXTENSION",
  "PG_TERMINATE_BACKEND",
  "PG_CANCEL_BACKEND",
  "PG_READ_FILE",
  "PG_WRITE_FILE",
  "PG_LS_DIR",
  "LO_IMPORT",
  "LO_EXPORT",
  "NEXTVAL",
  "SETVAL",
]);

const DEFAULT_SQL_FIELD_NAMES = [
  "sql",
  "query",
  "statement",
  "statements",
  "queries",
] as const;

type SqlToken =
  | { readonly kind: "word"; readonly value: string }
  | { readonly kind: "ident"; readonly value: string }
  | { readonly kind: "string" }
  | { readonly kind: "semicolon" }
  | { readonly kind: "other" };

type TokenizeResult =
  | { readonly ok: true; readonly tokens: readonly SqlToken[] }
  | { readonly ok: false; readonly reason: string };

function isWordStart(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_"
  );
}

function isWordContinue(ch: string): boolean {
  return isWordStart(ch) || (ch >= "0" && ch <= "9") || ch === "$";
}

function tokenizeSql(sql: string): TokenizeResult {
  const tokens: SqlToken[] = [];
  const len = sql.length;
  let i = 0;

  while (i < len) {
    const ch = sql[i]!;

    // Whitespace (ASCII and Unicode whitespace)
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comment: -- ...
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // MySQL line comment: # ...
    if (ch === "#") {
      i += 1;
      while (i < len && sql[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Block comment: /* ... */ (reject MySQL executable versioned comments /*! ... */)
    if (ch === "/" && sql[i + 1] === "*") {
      if (sql[i + 2] === "!") {
        return {
          ok: false,
          reason: "策略拒绝：只读环境禁止可执行版本注释 (/*!...*/)",
        };
      }
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) {
        return {
          ok: false,
          reason: "策略拒绝：存在未闭合的 SQL 块注释",
        };
      }
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      i += 1;
      let closed = false;
      while (i < len) {
        if (sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        return {
          ok: false,
          reason: "策略拒绝：存在未闭合的 SQL 字符串字面量",
        };
      }
      tokens.push({ kind: "string" });
      continue;
    }

    // Quoted identifier: "..." or `...`
    if (ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      let ident = "";
      let closed = false;
      while (i < len) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            ident += quote;
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        ident += sql[i]!;
        i += 1;
      }
      if (!closed) {
        return {
          ok: false,
          reason: "策略拒绝：存在未闭合的 SQL 引号标识符",
        };
      }
      tokens.push({ kind: "ident", value: ident.toUpperCase() });
      continue;
    }

    // PostgreSQL dollar-quoted strings ($$...$$ or $tag$...$tag$)
    if (ch === "$") {
      const rest = sql.slice(i);
      if (/^\$[A-Za-z_0-9]*\$/.test(rest)) {
        return {
          ok: false,
          reason: "策略拒绝：只读环境禁止美元引号代码块 ($$...$$)",
        };
      }
      i += 1;
      tokens.push({ kind: "other" });
      continue;
    }

    if (ch === ";") {
      i += 1;
      tokens.push({ kind: "semicolon" });
      continue;
    }

    if (isWordStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isWordContinue(sql[i]!)) {
        i += 1;
      }
      tokens.push({
        kind: "word",
        value: sql.slice(start, i).toUpperCase(),
      });
      continue;
    }

    i += 1;
    tokens.push({ kind: "other" });
  }

  return { ok: true, tokens };
}

export function validateReadOnlySql(
  sql: string
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const lexed = tokenizeSql(sql);
  if (!lexed.ok) {
    return lexed;
  }

  const tokens = [...lexed.tokens];
  // Allow at most one trailing semicolon
  if (tokens.length > 0 && tokens[tokens.length - 1]!.kind === "semicolon") {
    tokens.pop();
  }

  if (tokens.length === 0) {
    return {
      ok: false,
      reason: "策略拒绝：只读环境禁止空的或仅包含注释的 SQL 语句",
    };
  }

  if (tokens.some((t) => t.kind === "semicolon")) {
    return {
      ok: false,
      reason: "策略拒绝：只读环境禁止多语句 SQL（包含额外分号）",
    };
  }

  const first = tokens[0]!;
  if (first.kind !== "word" || !ALLOWED_LEADING_KEYWORDS.has(first.value)) {
    const label = first.kind === "word" || first.kind === "ident" ? first.value : first.kind;
    return {
      ok: false,
      reason: `策略拒绝：只读环境仅允许 SELECT/WITH/SHOW/DESCRIBE/EXPLAIN/VALUES，禁止 "${label}"`,
    };
  }

  for (const token of tokens) {
    if (token.kind === "word" && FORBIDDEN_KEYWORDS.has(token.value)) {
      return {
        ok: false,
        reason: `策略拒绝：只读环境禁止包含写/副作用关键字 "${token.value}"`,
      };
    }
    if (token.kind === "ident" && FORBIDDEN_FUNCTIONS.has(token.value)) {
      return {
        ok: false,
        reason: `策略拒绝：只读环境禁止调用危险函数 "${token.value}"`,
      };
    }
  }

  return { ok: true };
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStrings(item, out);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectStrings(v, out);
    }
  }
}

function extractSqlStatements(
  input: unknown,
  sqlFields: readonly string[]
): string[] {
  if (typeof input === "string") {
    return [input];
  }
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const targeted: string[] = [];
    let matchedField = false;
    for (const field of sqlFields) {
      if (field in obj) {
        matchedField = true;
        collectStrings(obj[field], targeted);
      }
    }
    if (matchedField) {
      return targeted;
    }
  }
  const fallback: string[] = [];
  collectStrings(input, fallback);
  return fallback;
}

function matchesToolName(
  matcher: string | readonly string[] | RegExp,
  toolName: string
): boolean {
  if (typeof matcher === "string") {
    return toolName === matcher;
  }
  if (matcher instanceof RegExp) {
    return matcher.test(toolName);
  }
  return matcher.includes(toolName);
}

export interface ReadOnlySqlPolicyOptions {
  readonly sqlFields?: readonly string[];
}

/**
 * Deterministic lexical syscall-entry gate enforcing single-statement read-only SQL.
 * Operates on parsed SQL tokens rather than raw JSON.stringify regexes so newlines,
 * tabs, comments, stacked queries, write CTEs, PRAGMA/COPY/INTO, etc. cannot bypass it.
 */
export function createReadOnlySqlPolicy(
  toolName: string | readonly string[] | RegExp = "run_sql",
  options: ReadOnlySqlPolicyOptions = {}
): SecurityPolicy {
  const sqlFields = options.sqlFields ?? DEFAULT_SQL_FIELD_NAMES;
  const label =
    typeof toolName === "string"
      ? toolName
      : toolName instanceof RegExp
      ? toolName.source
      : toolName.join(",");

  return {
    name: `read-only-sql:${label}`,
    onEntry: (entry) => {
      if (!matchesToolName(toolName, entry.toolName)) {
        return { allow: true };
      }

      const statements = extractSqlStatements(entry.input, sqlFields);
      if (statements.length === 0) {
        return {
          allow: false,
          capability: "db:write",
          reason: "策略拒绝：未检测到可校验的只读 SQL 文本参数",
        };
      }

      for (const sql of statements) {
        const verdict = validateReadOnlySql(sql);
        if (!verdict.ok) {
          return {
            allow: false,
            capability: "db:write",
            reason: verdict.reason,
          };
        }
      }

      return { allow: true };
    },
  };
}
