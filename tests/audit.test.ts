import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AuditContext,
  extractPartialFindings,
  summarizeTrace,
} from "../audit/index.js";

describe("audit/: Orthogonal AuditContext, Causal Aux Ordering & Trace Formatting", () => {
  it("forkChild inherits immutable traceId (loginuid) and links parent/child tree", () => {
    const parent = new AuditContext({ taskId: "task-root", traceId: "trace-42" });
    const child = parent.forkChild("task-sub-1");

    assert.equal(child.traceId, "trace-42");
    assert.equal(child.parentTaskId, "task-root");
    assert.equal(child.parent, parent);
    assert.equal(parent.children.length, 1);
    assert.equal(parent.children[0], child);
  });

  it("recordAux preserves strict causal ordering [primaryTool, auxEvent] regardless of timing (AUD-014)", () => {
    const audit = new AuditContext({ taskId: "t1" });
    audit.beginTurn(2);
    audit.beginSyscall("call-1", "browser_click", { selector: 'a[id="up_42"]' });

    // Aux event recorded before endSyscall (just like Pi tool_result firing before tool_execution_end)
    audit.recordAux("call-1", {
      tool: "harness_auto_login",
      args: { url: "http://127.0.0.1/login" },
      result: "Harness automatically logged in",
    });
    audit.endSyscall("call-1", "browser_click", "Clicked up_42 — now at /login", false);
    audit.setContextSize(4);
    audit.endTurn();

    const turns = audit.getTurns();
    assert.equal(turns.length, 1);
    assert.deepEqual(
      turns[0]!.toolEvents.map((e) => e.tool),
      ["browser_click", "harness_auto_login"]
    );
    assert.equal(turns[0]!.contextSize, 4);

    const summary = summarizeTrace(turns);
    assert.ok(summary.includes("browser_click"));
    assert.ok(summary.includes("harness_auto_login"));

    const partial = extractPartialFindings(turns);
    assert.ok(partial.includes("[Partial findings before guardrail stop]"));
    assert.ok(partial.includes("browser_click"));
  });

  it("supports first-match-wins AuditRule filtering and zero-record disabled mode", () => {
    const filtered = new AuditContext({
      taskId: "t2",
      rules: [
        { eventType: "syscall", toolName: "noisy_ping", action: "NEVER" },
        { eventType: "syscall", action: "ALWAYS" },
      ],
    });
    filtered.beginTurn(1);
    filtered.beginSyscall("c1", "noisy_ping", {});
    filtered.endSyscall("c1", "noisy_ping", "pong", false);
    filtered.beginSyscall("c2", "read_file", { path: "a.ts" });
    filtered.endSyscall("c2", "read_file", "content", false);
    filtered.endTurn();

    assert.deepEqual(
      filtered.getTurns()[0]!.toolEvents.map((e) => e.tool),
      ["read_file"]
    );

    filtered.setEnabled(false);
    filtered.recordSecurity({
      decision: "deny",
      toolName: "run_sql",
      reason: "blocked",
    });
    assert.equal(filtered.getSecurityEvents().length, 0);
  });
});
