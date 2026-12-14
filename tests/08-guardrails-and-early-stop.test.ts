import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import {
  combineGuardrails,
  maxConsecutiveToolErrors,
  maxIterations,
  maxMessages,
  stopAfterUpvote,
} from "../agent/4-guardrails.js";
import { runLoop } from "../agent/5-loop.js";

describe("Lesson 08: Pi SDK 可组合护栏与提前终止", () => {
  const pollingTool = defineTool({
    name: "check_status",
    label: "Check Status",
    description: "检查任务状态",
    parameters: Type.Object({}),
    executionMode: "sequential",
    execute: async () => ({
      content: [{ type: "text", text: "still pending" }],
      details: {},
    }),
  });

  const flakyTool = defineTool({
    name: "call_upstream",
    label: "Call Upstream",
    description: "调用不稳定上游",
    parameters: Type.Object({}),
    executionMode: "sequential",
    execute: async () => {
      throw new Error("503 Service Unavailable");
    },
  });

  it("8.1 maxIterations：第 2 轮精准刹停，绝不发第 3 次模型请求", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-iter" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("不应到达"),
    ]);

    const result = await runLoop(faux.getModel(), "一直轮询", [pollingTool], {
      modelRuntime,
      guardrails: maxIterations(2),
    });

    assert.equal(result.stoppedBy, "guardrail");
    assert.ok(result.answer.includes("iteration limit (2)"));
    assert.equal(faux.state.callCount, 2);
  });

  it("8.2 maxMessages：上下文超限立即熔断", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-msgs" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("不应到达"),
    ]);

    const result = await runLoop(faux.getModel(), "开始", [pollingTool], {
      modelRuntime,
      guardrails: maxMessages(2),
    });

    assert.equal(result.stoppedBy, "guardrail");
    assert.ok(result.answer.includes("context too large"));
    assert.equal(faux.state.callCount, 1);
  });

  it("8.3 maxConsecutiveToolErrors：连续工具报错 2 次触发连错熔断器", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-err" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
      fauxAssistantMessage([fauxToolCall("call_upstream", {})]),
    ]);

    const result = await runLoop(faux.getModel(), "调上游", [flakyTool], {
      modelRuntime,
      guardrails: maxConsecutiveToolErrors(2),
    });

    assert.equal(result.stoppedBy, "guardrail");
    assert.ok(result.answer.includes("consecutive tool errors"));
    assert.equal(faux.state.callCount, 2);
  });

  it("8.4 stopAfterUpvote：点赞成功后立刻以 success 提前终止", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-early" });
    modelRuntime.registerNativeProvider(faux.provider);

    let upvoted: { id: string; title?: string; rank?: number } | null = null;
    const upvoteTool = defineTool({
      name: "upvote",
      label: "Upvote",
      description: "点赞",
      parameters: Type.Object({ id: Type.String() }),
      executionMode: "sequential",
      execute: async (_id, { id }) => {
        upvoted = { id, title: "Pi SDK Harness Guide", rank: 1 };
        return { content: [{ type: "text", text: `Upvoted ${id}` }], details: {} };
      },
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("upvote", { id: "999" })]),
      fauxAssistantMessage("不应发多余总结请求"),
    ]);

    const result = await runLoop(faux.getModel(), "给 999 点赞", [upvoteTool], {
      modelRuntime,
      guardrails: combineGuardrails(
        stopAfterUpvote(() => upvoted),
        maxIterations(10)
      ),
    });

    assert.equal(result.stoppedBy, "success");
    assert.ok(result.answer.includes("Pi SDK Harness Guide"));
    assert.equal(faux.state.callCount, 1);
  });

  it("8.5 AUD-006 回归：第 2 轮直接给出最终文本答案时，maxIterations(2) 绝不吞掉正确答案", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-aud006" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("最终确认结果：OK-42"),
    ]);

    const result = await runLoop(faux.getModel(), "检查后回答", [pollingTool], {
      modelRuntime,
      guardrails: maxIterations(2),
    });

    assert.equal(result.stoppedBy, "model");
    assert.equal(result.answer, "最终确认结果：OK-42");
    assert.equal(faux.state.callCount, 2);
  });

  it("8.6 AUD-007 回归：Guardrail 位于 Trim 之前，maxContextMessages(3) < maxMessages(4) 时仍能正确熔断", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-08-aud007" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage([fauxToolCall("check_status", {})]),
      fauxAssistantMessage("不应到达第 3 轮"),
    ]);

    const result = await runLoop(faux.getModel(), "触发消息预算护栏", [pollingTool], {
      modelRuntime,
      maxContextMessages: 3,
      guardrails: maxMessages(4),
    });

    assert.equal(result.stoppedBy, "guardrail");
    assert.ok(result.answer.includes("context too large"));
    assert.equal(faux.state.callCount, 2);
  });
});
