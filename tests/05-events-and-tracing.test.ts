import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createAgentSession, defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import {
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
} from "../agent/3-context.js";
import { runLoop } from "../agent/5-loop.js";
import { createCalculatorTool } from "../tools/dynamic-factory.js";

describe("Lesson 05: Pi SDK 事件流与结构化 Trace", () => {
  it("5.1 监听 session.subscribe() 发出的完整生命周期事件顺序", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-05-events" });
    modelRuntime.registerNativeProvider(faux.provider);

    const priceTool = defineTool({
      name: "lookup_price",
      label: "Lookup Price",
      description: "查询商品价格",
      parameters: Type.Object({ sku: Type.String() }),
      executionMode: "sequential",
      execute: async (_id, { sku }) => ({
        content: [{ type: "text", text: `${sku}: $99` }],
        details: {},
      }),
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("lookup_price", { sku: "PI-001" })]),
      fauxAssistantMessage("PI-001 价格是 $99。"),
    ]);

    const settingsManager = createSettingsManager();
    const resourceLoader = await createHarnessResourceLoader({ settingsManager });
    const { session } = await createAgentSession({
      cwd: process.cwd(),
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: createSessionManager(),
      settingsManager,
      noTools: "builtin",
      customTools: [priceTool],
    });

    const timeline: string[] = [];
    const unsub = session.subscribe((e) => {
      if (
        e.type === "agent_start" ||
        e.type === "turn_start" ||
        e.type === "tool_execution_start" ||
        e.type === "tool_execution_end" ||
        e.type === "turn_end" ||
        e.type === "agent_end"
      ) {
        timeline.push(e.type);
      }
    });

    try {
      await session.prompt("PI-001 多少钱？");
    } finally {
      unsub();
      session.dispose();
    }

    assert.deepEqual(timeline, [
      "agent_start",
      "turn_start",
      "tool_execution_start",
      "tool_execution_end",
      "turn_end",
      "turn_start",
      "turn_end",
      "agent_end",
    ]);
  });

  it("5.2 runLoop 自动归档结构化 Trace（含工具报错与自愈记录）", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-05-loop" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 0 })]),
      fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 2 })]),
      fauxAssistantMessage("结果是 5"),
    ]);

    const result = await runLoop(
      faux.getModel(),
      "计算 10 / 2",
      [createCalculatorTool()],
      { modelRuntime }
    );

    assert.equal(result.stoppedBy, "model");
    assert.equal(result.iterations, 3);
    assert.equal(result.trace[0]!.toolEvents[0]!.isError, true);
    assert.equal(result.trace[1]!.toolEvents[0]!.isError, false);
    assert.equal(result.trace[2]!.outcome, "answer");
  });
});
