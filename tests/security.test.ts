import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AuditContext } from "../audit/index.js";
import {
  ALL_CAPABILITIES,
  attenuateCapabilities,
  createCapabilityMask,
  createPatternRedactorPolicy,
  createReadOnlySqlPolicy,
  createUrlAllowlist,
  READ_ONLY_CAPABILITIES,
  SecurityGate,
} from "../security/index.js";

describe("security/: ACL_MASK Attenuation, Syscall SecurityGate & Policy Modules", () => {
  it("attenuateCapabilities monotonically narrows permissions and prevents escalation", () => {
    const readOnly = attenuateCapabilities(ALL_CAPABILITIES, READ_ONLY_CAPABILITIES);
    assert.equal(readOnly.has("fs:read"), true);
    assert.equal(readOnly.has("fs:write"), false);
    assert.equal(readOnly.has("task:delegate"), false);

    // Attempt to re-grant fs:write from a read-only parent must fail (intersection stays read-only)
    const attemptedEscalation = attenuateCapabilities(
      readOnly,
      createCapabilityMask(["fs:read", "fs:write"])
    );
    assert.equal(attemptedEscalation.has("fs:read"), true);
    assert.equal(attemptedEscalation.has("fs:write"), false);
  });

  it("SecurityGate enforces capabilities, SQL read-only gate, chained redactors, and AVC audit", () => {
    const audit = new AuditContext({ taskId: "sec-task" });
    const gate = new SecurityGate({
      capabilities: ALL_CAPABILITIES,
      policies: [
        createReadOnlySqlPolicy(),
        createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[API_KEY_REDACTED]", "api-key"),
        createPatternRedactorPolicy(/1[3-9]\d{9}/g, "[PHONE_REDACTED]", "phone"),
      ],
      audit,
    });

    const sqlDrop = gate.checkEntry({
      toolName: "run_sql",
      input: { sql: "DROP TABLE users" },
      requiredCapabilities: ["db:read"],
    });
    assert.equal(sqlDrop.allow, false);
    assert.equal(audit.getSecurityEvents().length, 1);
    assert.equal(audit.getSecurityEvents()[0]!.decision, "deny");

    const sqlSelect = gate.checkEntry({
      toolName: "run_sql",
      input: { sql: "SELECT count(*) FROM users" },
      requiredCapabilities: ["db:read"],
    });
    assert.equal(sqlSelect.allow, true);

    const exit = gate.filterExit({
      toolName: "read_config",
      toolCallId: "c1",
      content: [
        { type: "text", text: "api_key=sk-secret-999 phone=13812345678 host=ok" },
      ],
    });
    assert.equal(exit.modified, true);
    assert.equal(
      exit.content[0]!.text,
      "api_key=[API_KEY_REDACTED] phone=[PHONE_REDACTED] host=ok"
    );

    // Forked child inherits parent redactors while attenuating to read-only (AUD-022)
    const childAudit = audit.forkChild("child-sec");
    const childGate = gate.fork({
      capabilityMask: READ_ONLY_CAPABILITIES,
      audit: childAudit,
    });
    const writeBlocked = childGate.checkEntry({
      toolName: "replace_in_file",
      input: {},
      requiredCapabilities: ["fs:write"],
    });
    assert.equal(writeBlocked.allow, false);
    assert.equal(childAudit.getSecurityEvents()[0]!.capability, "fs:write");

    const childRedacted = childGate.filterExit({
      toolName: "read_file",
      toolCallId: "c2",
      content: [{ type: "text", text: "token=sk-child-123" }],
    });
    assert.equal(childRedacted.content[0]!.text, "token=[API_KEY_REDACTED]");
  });

  it("createUrlAllowlist strictly enforces protocol, host, and path allowlists (AUD-011)", () => {
    const isAllowed = createUrlAllowlist({
      hosts: ["news.ycombinator.com", "127.0.0.1", "localhost"],
      paths: ["/login", "/vote"],
    });
    assert.equal(isAllowed("https://news.ycombinator.com/login?goto=news"), true);
    assert.equal(isAllowed("http://127.0.0.1:43210/login?goto=vote&id=102"), true);
    assert.equal(isAllowed("https://evil.com/login"), false);
    assert.equal(isAllowed("https://news.ycombinator.com.evil.com/login"), false);
    assert.equal(isAllowed("javascript://news.ycombinator.com/login"), false);
    assert.equal(isAllowed("https://news.ycombinator.com/item?id=login"), false);
  });

  it("createReadOnlySqlPolicy blocks newline/comment/CTE/stacked/DDL/side-effect bypasses without false positives (F-01)", () => {
    const gate = new SecurityGate({
      capabilities: ALL_CAPABILITIES,
      policies: [createReadOnlySqlPolicy()],
    });

    const bypassInputs: unknown[] = [
      { sql: "SELECT 1;\nDROP TABLE users" },
      { sql: "SELECT 1;\tDELETE FROM users" },
      { sql: "WITH x AS (\nDELETE FROM users RETURNING *) SELECT * FROM x" },
      { sql: "/*!50000DROP TABLE users*/" },
      { sql: "REPLACE INTO users VALUES (1, 'a')" },
      { sql: "SELECT * INTO backup FROM users" },
      { sql: "COPY users TO PROGRAM 'id'" },
      { sql: "ATTACH DATABASE '/tmp/x.db' AS x" },
      { sql: "PRAGMA writable_schema=1" },
      { sql: "DO $$BEGIN EXECUTE 'DR'||'OP TABLE users'; END$$" },
      { sql: "SELECT load_extension('/tmp/evil.so')" },
      { sql: 'SELECT "load_extension"(\'/tmp/evil.so\')' },
      { sql: "CALL wipe_all()" },
      { sql: "VACUUM" },
      { sql: "EXPLAIN ANALYZE DELETE FROM users" },
      { sql: "SELECT 1 /* unterminated comment" },
      { sql: "SELECT 'unterminated string" },
      { sql: "-- only a comment" },
      {},
    ];

    for (const input of bypassInputs) {
      const res = gate.checkEntry({
        toolName: "run_sql",
        input,
        requiredCapabilities: ["db:read"],
      });
      assert.equal(
        res.allow,
        false,
        `Expected SQL input to be blocked: ${JSON.stringify(input)}`
      );
    }

    const allowedInputs: unknown[] = [
      { sql: "SELECT id, name\nFROM users\nWHERE status = 'active';" },
      { sql: "SELECT * FROM audit_logs WHERE action = 'DELETE' AND note = 'DROP'" },
      { sql: "/* safe comment */\nWITH active AS (SELECT id FROM users) SELECT * FROM active" },
      { sql: "SELECT 1", note: "do not update or drop this query" },
      { sql: "EXPLAIN SELECT * FROM users WHERE id = 1" },
    ];

    for (const input of allowedInputs) {
      const res = gate.checkEntry({
        toolName: "run_sql",
        input,
        requiredCapabilities: ["db:read"],
      });
      assert.equal(
        res.allow,
        true,
        `Expected legitimate read-only SQL to be allowed: ${JSON.stringify(input)}`
      );
    }
  });
});
