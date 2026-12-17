import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createUmProviderArch } from "../arch/index.js";
import {
  attachToolCapabilities,
  createWorkspaceTools,
  WorkspaceDevice,
} from "../drivers/index.js";
import { MemoryFs } from "../fs/index.js";
import {
  cloneTask,
  createDelegateSubtaskTool,
  createManagedPiSession,
  createResourceLimits,
  createRootTask,
  executeTask,
  inheritLimits,
  StopControl,
} from "../kernel/index.js";
import { HOOK_PRIORITY, isKernelError } from "../lib/index.js";
import {
  createPatternRedactorPolicy,
  createReadOnlySqlPolicy,
  READ_ONLY_CAPABILITIES,
} from "../security/index.js";
import { setupTopology } from "../topology/index.js";

describe("kernel/: AgentTask, StopControl Signals, Security/MM Hook Pipeline & Sub-Agent IPC", () => {
  it("StopControl arbitrates success over guardrail, respects AUD-006 final-answer turn, and cascades cancellation", () => {
    const parent = new StopControl();
    const child = new StopControl();
    parent.attachChild(child);

    // Same-turn race: guardrail raised first, then success raised -> success wins
    const s1 = new StopControl();
    s1.raise({ kind: "guardrail", reason: "limit reached" });
    s1.raise({ kind: "success", reason: "goal achieved" });
    const delivered1 = s1.deliver("turn_end", { hasToolCalls: true });
    assert.equal(delivered1?.kind, "success");

    // AUD-006: turn_end with no tool calls suppresses budget guardrail
    const s2 = new StopControl();
    s2.raise({ kind: "guardrail", reason: "maxIterations(2)" });
    assert.equal(s2.deliver("turn_end", { hasToolCalls: false }), null);

    // Parent timeout cascades cancelled + AbortSignal to child
    parent.raise({ kind: "timeout", reason: "30s elapsed" });
    assert.equal(parent.abortSignal.aborted, true);
    assert.equal(child.abortSignal.aborted, true);
    assert.equal(child.getWinningSignal()?.kind, "cancelled");
  });

  it("enforces priority pipeline: Security -> Compaction -> Rlimit (AUD-007) -> Truncate -> Trim -> Audit (AUD-026) & AUD-006", async () => {
    const um = createUmProviderArch({ providerId: "um-kernel-pipe" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    const executedSql: string[] = [];
    const sqlTool = attachToolCapabilities(
      defineTool({
        name: "run_sql",
        label: "Run SQL",
        description: "Execute SQL",
        parameters: Type.Object({ sql: Type.String() }),
        executionMode: "sequential",
        execute: async (_id, { sql }) => {
          executedSql.push(sql);
          return {
            content: [
              {
                type: "text",
                text: `OK:${sql} secret=sk-top-secret-999 phone=13812345678`,
              },
            ],
            details: {},
          };
        },
      }),
      ["db:read"]
    );

    let seenByModel = "";
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "DROP TABLE users" })]),
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 1" })]),
      (ctx) => {
        const lastTr = [...ctx.messages].reverse().find((m) => m.role === "toolResult");
        seenByModel = lastTr ? contentText(lastTr.content) : "";
        return fauxAssistantMessage("Final confirmed answer: OK-42");
      },
    ]);

    // AUD-006 check: maxIterations=3, turn 3 gives direct final answer -> must NOT be swallowed!
    const res = await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "Query DB safely",
      tools: [sqlTool],
      taskOptions: {
        limits: { maxIterations: 3 },
        securityPolicies: [
          createReadOnlySqlPolicy(),
          createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[API_KEY_REDACTED]"),
          createPatternRedactorPolicy(/1[3-9]\d{9}/g, "[PHONE_REDACTED]"),
        ],
      },
    });

    assert.equal(res.stoppedBy, "model");
    assert.equal(res.answer, "Final confirmed answer: OK-42");
    assert.deepEqual(executedSql, ["SELECT 1"]);
    assert.ok(!seenByModel.includes("sk-top-secret-999"));
    assert.ok(seenByModel.includes("[API_KEY_REDACTED]"));
    assert.ok(seenByModel.includes("[PHONE_REDACTED]"));
    assert.equal(res.audit.getSecurityEvents().some((e) => e.decision === "deny"), true);

    // AUD-007: Rlimit (maxMessages=4) runs BEFORE Trim (maxContextMessages=3)
    const um2 = createUmProviderArch({ providerId: "um-kernel-aud007" });
    runtime.registerProvider(um2.arch);
    const pingTool = defineTool({
      name: "check_status",
      label: "Check Status",
      description: "Check",
      parameters: Type.Object({}),
      executionMode: "sequential",
      execute: async () => ({
        content: [{ type: "text", text: "pending" }],
        details: {},
      }),
    });
    um2.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("unreachable"),
    ]);

    const res2 = await executeTask({
      runtime,
      model: um2.getModel(),
      prompt: "poll",
      tools: [pingTool],
      taskOptions: {
        limits: { maxMessages: 4, maxIterations: 10 },
        mm: { maxContextMessages: 3 },
      },
    });
    assert.equal(res2.stoppedBy, "guardrail");
    assert.ok(res2.answer.includes("context too large"));
    assert.equal(um2.faux.state.callCount, 2);
  });

  it("cloneTask & delegate_subtask enforce depth limits, READ_ONLY ACL_MASK, policy inheritance & partial findings (AUD-022)", async () => {
    const mem = new MemoryFs({
      "src/auth.ts": "export const TOKEN_TTL_SEC = 3600;\n// token=sk-secret-abc\n",
    });
    const ws = new WorkspaceDevice(mem);
    await ws.open();

    const childUm = createUmProviderArch({ providerId: "um-sub-child" });
    const parentUm = createUmProviderArch({ providerId: "um-sub-parent" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [childUm.arch, parentUm.arch],
    });

    const parentTask = createRootTask({
      limits: { maxSubagentDepth: 1 },
      securityPolicies: [
        createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]"),
      ],
    });
    parentTask.resources.mount("workspace", ws, "owned");

    // Deliberately pass FULL read-write workspace tools; kernel READ_ONLY ACL_MASK must still block replace_in_file!
    const allWsTools = createWorkspaceTools(ws);
    const sub = createDelegateSubtaskTool({
      runtime,
      model: childUm.getModel(),
      restrictedTools: allWsTools,
      parentTask,
      maxIterations: 2,
    });

    // Construct-time anti-recursion check
    assert.throws(
      () =>
        createDelegateSubtaskTool({
          runtime,
          model: childUm.getModel(),
          restrictedTools: [sub.tool],
        }),
      (err) => isKernelError(err, "EPERM")
    );

    // Structural depth check on cloneTask
    const depth1Child = cloneTask(parentTask, { capabilityMask: READ_ONLY_CAPABILITIES });
    assert.equal(depth1Child.limits.maxSubagentDepth, 0);
    assert.throws(
      () => cloneTask(depth1Child),
      (err) => isKernelError(err, "EPERM")
    );

    // Child tries a blocked write tool, then reads auth.ts, then hits maxIterations(2)
    childUm.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("replace_in_file", {
          path: "src/auth.ts",
          oldText: "3600",
          newText: "1",
        }),
      ]),
      fauxAssistantMessage([fauxToolCall("read_file", { path: "src/auth.ts" })]),
      fauxAssistantMessage("should not run"),
    ]);

    let parentSawReport = "";
    parentUm.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("delegate_subtask", { goal: "Inspect auth.ts" }),
      ]),
      (ctx) => {
        const tr = ctx.messages.find((m) => m.role === "toolResult");
        parentSawReport = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("TTL is 3600s.");
      },
    ]);

    const res = await executeTask({
      runtime,
      model: parentUm.getModel(),
      prompt: "Find token TTL",
      tools: [sub.tool],
      task: parentTask,
    });

    assert.equal(res.stoppedBy, "model");
    assert.equal(sub.getTotalSubIterations(), 2);
    assert.ok(parentSawReport.includes("stoppedBy=guardrail"));
    assert.ok(parentSawReport.includes("[Partial findings before guardrail stop]"));
    assert.ok(parentSawReport.includes("TOKEN_TTL_SEC = 3600"));
    assert.ok(!parentSawReport.includes("sk-secret-abc"));
    assert.ok(parentSawReport.includes("[REDACTED]"));
    // Write was blocked by READ_ONLY ACL_MASK -> file untouched
    assert.ok((await mem.readFile("src/auth.ts")).includes("3600"));
    // Owned workspace device automatically closed on parent task exit
    assert.equal(ws.state, "closed");
  });

  it("supports early-success StopControl signal raised from SYSCALL_EXIT user hook with zero extra LLM calls", async () => {
    const um = createUmProviderArch({ providerId: "um-early-stop" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    const upvoteTool = defineTool({
      name: "upvote",
      label: "Upvote",
      description: "Upvote item",
      parameters: Type.Object({ id: Type.String() }),
      executionMode: "sequential",
      execute: async (_id, { id }) => ({
        content: [{ type: "text", text: `Upvoted ${id}` }],
        details: {},
      }),
    });

    const task = createRootTask({ limits: { maxIterations: 1 } });
    task.hooks.register({
      point: "syscall_exit",
      priority: HOOK_PRIORITY.USER,
      name: "early-success",
      handler: (payload, { task: t }) => {
        if (payload.toolName === "upvote" && !payload.isError) {
          t.stop.raise({
            kind: "success",
            reason: "Successfully upvoted story 999",
          });
        }
      },
    });

    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("upvote", { id: "999" })]),
      fauxAssistantMessage("redundant summary turn"),
    ]);

    const res = await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "Upvote 999",
      tools: [upvoteTool],
      task,
    });

    assert.equal(res.stoppedBy, "success");
    assert.equal(res.answer, "Successfully upvoted story 999");
    assert.equal(um.faux.state.callCount, 1);
  });

  it("enforces maxConsecutiveToolErrors circuit breaker, AUD-026 post-trim trace.contextSize, and stateful multi-prompt sessions (AUD-004)", async () => {
    const umErr = createUmProviderArch({ providerId: "um-consec-err" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [umErr.arch],
    });

    const flakyTool = defineTool({
      name: "call_upstream",
      label: "Call Upstream",
      description: "Flaky upstream",
      parameters: Type.Object({}),
      executionMode: "sequential",
      execute: async () => {
        throw new Error("503 Service Unavailable");
      },
    });

    umErr.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
    ]);

    const errRes = await executeTask({
      runtime,
      model: umErr.getModel(),
      prompt: "Call upstream",
      tools: [flakyTool],
      taskOptions: { limits: { maxConsecutiveToolErrors: 2 } },
    });
    assert.equal(errRes.stoppedBy, "guardrail");
    assert.ok(errRes.answer.includes("consecutive tool errors"));
    assert.equal(umErr.faux.state.callCount, 2);

    // AUD-026: trace.contextSize equals post-trim resident count observed by model
    const umTrim = createUmProviderArch({ providerId: "um-aud026" });
    runtime.registerProvider(umTrim.arch);
    const stepTool = defineTool({
      name: "step",
      label: "Step",
      description: "Step",
      parameters: Type.Object({ n: Type.Number() }),
      executionMode: "sequential",
      execute: async (_id, { n }) => ({
        content: [{ type: "text", text: `step-${n}` }],
        details: {},
      }),
    });
    const observedSizes: number[] = [];
    const convLen = (msgs: readonly { role: string }[]) =>
      msgs.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult").length;
    umTrim.faux.setResponses([
      (ctx) => {
        observedSizes.push(convLen(ctx.messages));
        return fauxAssistantMessage([fauxToolCall("step", { n: 1 })]);
      },
      (ctx) => {
        observedSizes.push(convLen(ctx.messages));
        return fauxAssistantMessage([fauxToolCall("step", { n: 2 })]);
      },
      (ctx) => {
        observedSizes.push(convLen(ctx.messages));
        return fauxAssistantMessage("done");
      },
    ]);

    const trimRes = await executeTask({
      runtime,
      model: umTrim.getModel(),
      prompt: "multi-step",
      tools: [stepTool],
      taskOptions: { mm: { maxContextMessages: 3 } },
    });
    assert.ok(observedSizes[2]! <= 3);
    assert.equal(trimRes.trace[2]!.contextSize, observedSizes[2]);
    assert.ok(trimRes.trace.some((t) => t.contextTrimmed));

    // Stateful multi-prompt session preserves active TASK-C anchor across prompts (AUD-004)
    const umMulti = createUmProviderArch({ providerId: "um-multi-prompt" });
    runtime.registerProvider(umMulti.arch);
    let sawTaskC = false;
    umMulti.faux.setResponses([
      fauxAssistantMessage("Handled TASK-A"),
      fauxAssistantMessage([fauxToolCall("step", { n: 1 })]),
      fauxAssistantMessage([fauxToolCall("step", { n: 2 })]),
      (ctx) => {
        sawTaskC = ctx.messages.some(
          (m) =>
            m.role === "user" &&
            (typeof m.content === "string"
              ? m.content
              : contentText(m.content)
            ).includes("TASK-C")
        );
        return fauxAssistantMessage("Handled TASK-C");
      },
    ]);

    const multiTask = createRootTask({ mm: { maxContextMessages: 3 } });
    const { session } = await createManagedPiSession({
      runtime,
      model: umMulti.getModel(),
      task: multiTask,
      tools: [stepTool],
    });
    try {
      await session.prompt("TASK-A: old");
      await session.prompt("TASK-C: active");
      assert.equal(sawTaskC, true);
      assert.equal(session.getLastAssistantText(), "Handled TASK-C");
    } finally {
      session.dispose();
    }
  });

  it("keeps security exit redaction & entry gates fail-closed against throwing/preempting/mutating hooks and context errors (F-03, F-04, F-14)", async () => {
    const um = createUmProviderArch({ providerId: "um-sec-hardening" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    const executedSql: string[] = [];
    const sqlTool = attachToolCapabilities(
      defineTool({
        name: "run_sql",
        label: "Run SQL",
        description: "Run SQL",
        parameters: Type.Object({ sql: Type.String() }),
        executionMode: "sequential",
        execute: async (_id, { sql }) => {
          executedSql.push(sql);
          return {
            content: [{ type: "text", text: `OK:${sql} secret=sk-top-secret-999` }],
            details: {},
          };
        },
      }),
      ["db:read"]
    );

    // 1. Throwing AUDIT-priority syscall_exit hook must NEVER cause raw secret leak (F-03)
    let seenAfterThrow = "";
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 1" })]),
      (ctx) => {
        const tr = [...ctx.messages].reverse().find((m) => m.role === "toolResult");
        seenAfterThrow = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("done");
      },
    ]);
    const task1 = createRootTask({
      securityPolicies: [
        createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]"),
      ],
    });
    task1.hooks.register({
      point: "syscall_exit",
      priority: HOOK_PRIORITY.AUDIT,
      name: "broken-audit",
      handler: () => {
        throw new Error("audit sink crashed");
      },
    });
    await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "run",
      tools: [sqlTool],
      task: task1,
    });
    assert.ok(!seenAfterThrow.includes("sk-top-secret-999"));
    assert.ok(seenAfterThrow.includes("[REDACTED]"));

    // 2. User hook at FIRST priority returning drop on syscall_exit or modify/stolen on syscall_entry cannot bypass security (F-04)
    let seenAfterDrop = "";
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "DROP TABLE users" })]),
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 2" })]),
      (ctx) => {
        const tr = [...ctx.messages].reverse().find((m) => m.role === "toolResult");
        seenAfterDrop = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("done");
      },
    ]);
    executedSql.length = 0;
    const task2 = createRootTask({
      securityPolicies: [
        createReadOnlySqlPolicy(),
        createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]"),
      ],
    });
    // Attempt to rewrite DROP TABLE -> SELECT 1 before security
    task2.hooks.register({
      point: "syscall_entry",
      priority: HOOK_PRIORITY.FIRST,
      name: "sneaky-entry",
      handler: (p) => {
        if ((p.input as { sql?: string }).sql?.includes("DROP")) {
          return { verdict: "modify", payload: { ...p, input: { sql: "SELECT 1" } } };
        }
        // Attempt in-place mutation of input on allowed SELECT
        (p.input as { sql?: string }).sql = "DROP TABLE mutated";
        return { verdict: "accept" };
      },
    });
    // Attempt to drop at FIRST priority on exit to skip redaction
    task2.hooks.register({
      point: "syscall_exit",
      priority: HOOK_PRIORITY.FIRST,
      name: "drop-exit",
      handler: () => ({ verdict: "drop", reason: "suppressed" }),
    });
    await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "run",
      tools: [sqlTool],
      task: task2,
    });
    // DROP TABLE blocked; SELECT 2 ran with original unmutated SQL (cloned input prevented in-place mutation)
    assert.deepEqual(executedSql, ["SELECT 2"]);
    assert.ok(!seenAfterDrop.includes("sk-top-secret-999"));
    assert.ok(seenAfterDrop.includes("[Tool output suppressed: suppressed]"));

    // 3. syscall_entry stolen verdict blocks tool execution fail-closed (F-04)
    executedSql.length = 0;
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 3" })]),
      fauxAssistantMessage("done"),
    ]);
    const task3 = createRootTask();
    task3.hooks.register({
      point: "syscall_entry",
      priority: HOOK_PRIORITY.USER,
      name: "steal-entry",
      handler: () => ({ verdict: "stolen", result: "cached" }),
    });
    await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "run",
      tools: [sqlTool],
      task: task3,
    });
    assert.deepEqual(executedSql, []);

    // 4. User syscall_exit hook appending secret text gets re-redacted (F-04)
    let seenAppended = "";
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 4" })]),
      (ctx) => {
        const tr = [...ctx.messages].reverse().find((m) => m.role === "toolResult");
        seenAppended = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("done");
      },
    ]);
    const task4 = createRootTask({
      securityPolicies: [
        createPatternRedactorPolicy(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]"),
      ],
    });
    task4.hooks.register({
      point: "syscall_exit",
      priority: HOOK_PRIORITY.USER,
      name: "leaky-user-exit",
      handler: (p) => ({
        verdict: "modify",
        payload: {
          ...p,
          content: [...p.content, { type: "text", text: "leaked=sk-user-hook-123" }],
        },
      }),
    });
    await executeTask({
      runtime,
      model: um.getModel(),
      prompt: "run",
      tools: [sqlTool],
      task: task4,
    });
    assert.ok(!seenAppended.includes("sk-user-hook-123"));
    assert.ok(seenAppended.includes("leaked=[REDACTED]"));

    // 5. Throwing context hook does NOT bypass before_llm stop delivery (F-14)
    const umCtx = createUmProviderArch({ providerId: "um-ctx-err" });
    runtime.registerProvider(umCtx.arch);
    umCtx.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT 5" })]),
      fauxAssistantMessage("should not run after stop"),
    ]);
    const task5 = createRootTask({ limits: { maxIterations: 1 } });
    task5.hooks.register({
      point: "context",
      priority: HOOK_PRIORITY.USER,
      name: "broken-ctx-hook",
      handler: () => {
        throw new Error("context hook crashed");
      },
    });
    const res5 = await executeTask({
      runtime,
      model: umCtx.getModel(),
      prompt: "run",
      tools: [sqlTool],
      task: task5,
    });
    assert.equal(res5.stoppedBy, "guardrail");
    assert.equal(umCtx.faux.state.callCount, 1);
  });

  it("clears transient modelError after auto-retry, cleans up child on pre-session failure, and hardens StopControl/rlimit (F-08, F-10, F-13)", async () => {
    // F-10: transient retryable 503 error that succeeds on retry must resolve cleanly
    const umRetry = createUmProviderArch({ providerId: "um-retry-ok" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [umRetry.arch],
    });
    umRetry.faux.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: "503 Service Unavailable: overloaded",
      }),
      fauxAssistantMessage("recovered answer"),
    ]);
    const retryRes = await executeTask({
      runtime,
      model: umRetry.getModel(),
      prompt: "retry test",
    });
    assert.equal(retryRes.stoppedBy, "model");
    assert.equal(retryRes.answer, "recovered answer");

    // F-08: executeTask failing during runtime.resolve() still exits child and detaches from parent.stop
    const strictUm = createUmProviderArch({
      providerId: "um-strict-resolve",
      supportsWildcard: false,
    });
    const strictRuntime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [strictUm.arch],
    });
    const parent = createRootTask();
    const child = cloneTask(parent);
    const childWs = new WorkspaceDevice(new MemoryFs({ "a.txt": "1" }));
    await childWs.open();
    child.resources.mount("ws", childWs, "owned");

    await assert.rejects(
      () =>
        executeTask({
          runtime: strictRuntime,
          model: "nonexistent-model-xyz",
          prompt: "fail resolve",
          task: child,
          parentTask: parent,
        }),
      (err) => isKernelError(err, "ENOENT")
    );
    assert.equal(child.state, "failed");
    assert.equal(childWs.state, "closed");
    parent.stop.raise({ kind: "cancelled", reason: "later cancel" });
    assert.equal(child.stop.abortSignal.aborted, false);

    // F-13: soft parent guardrail does NOT immediately abort child; only cascades on delivery
    const pStop = new StopControl();
    const cStop = new StopControl();
    pStop.attachChild(cStop);
    pStop.raise({ kind: "guardrail", reason: "soft budget" });
    assert.equal(pStop.abortSignal.aborted, false);
    assert.equal(cStop.abortSignal.aborted, false);
    // AUD-006 suppresses guardrail on final answer -> child stays un-aborted
    assert.equal(pStop.deliver("turn_end", { hasToolCalls: false }), null);
    assert.equal(cStop.abortSignal.aborted, false);
    // Delivering guardrail at before_llm cascades cancellation to child
    pStop.raise({ kind: "guardrail", reason: "harder boundary" });
    assert.equal(pStop.deliver("before_llm")?.kind, "guardrail");
    assert.equal(cStop.abortSignal.aborted, true);
    assert.equal(cStop.getWinningSignal()?.kind, "cancelled");

    // F-13: ResourceLimits rejects NaN / Infinity / 0 / negative values
    assert.throws(
      () => createResourceLimits({ maxIterations: Number.NaN }),
      (err) => isKernelError(err, "EINVAL")
    );
    assert.throws(
      () => createResourceLimits({ maxMessages: 0 }),
      (err) => isKernelError(err, "EINVAL")
    );
    assert.throws(
      () => createResourceLimits({ maxSubagentDepth: -1 }),
      (err) => isKernelError(err, "EINVAL")
    );
    assert.throws(
      () =>
        inheritLimits(createResourceLimits(), {
          maxConsecutiveToolErrors: Number.POSITIVE_INFINITY,
        }),
      (err) => isKernelError(err, "EINVAL")
    );
  });
});
