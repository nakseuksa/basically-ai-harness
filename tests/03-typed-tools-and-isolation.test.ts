import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../agent/2-model.js";
import {
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
} from "../agent/3-context.js";
import {
  createOrderDatabaseTools,
  createOrderSearchTool,
  createPingTool,
  createWeatherLookupTool,
} from "../tools/showcase.js";

describe("Lesson 03: Pi SDK 强类型工具设计与白名单隔离", () => {
  it("3.1 工具白名单隔离：noTools: 'builtin' 屏蔽默认编程工具，只暴露显式传入的 customTools", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-03-isolation" });
    modelRuntime.registerNativeProvider(faux.provider);

    let declaredToolNames: string[] = [];
    faux.setResponses([
      (ctx) => {
        declaredToolNames = getCurrentTools(ctx.messages).map((t) => t.name);
        return fauxAssistantMessage("当前仅可使用 ping 工具。");
      },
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
      customTools: [createPingTool()],
    });

    try {
      await session.prompt("你有哪些工具？");
      assert.deepEqual(declaredToolNames, ["ping"]);
    } finally {
      session.dispose();
    }
  });

  it("3.2 枚举防呆设计：TypeBox Union 锁死 CELSIUS / FAHRENHEIT 并完成换算", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-03-enum" });
    modelRuntime.registerNativeProvider(faux.provider);

    let toolOutput = "";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo", unit: "FAHRENHEIT" })]),
      (ctx) => {
        const tr = ctx.messages.find((m) => m.role === "toolResult");
        toolOutput = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("东京气温约 71.6°F。");
      },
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
      customTools: [createWeatherLookupTool()],
    });

    try {
      await session.prompt("用华氏度查东京气温");
      assert.equal(toolOutput, "Tokyo: 71.6°F");
      assert.equal(session.getLastAssistantText(), "东京气温约 71.6°F。");
    } finally {
      session.dispose();
    }
  });

  it("3.3 复杂嵌套对象参数与 Schema 自发现两步查询", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-03-nested" });
    modelRuntime.registerNativeProvider(faux.provider);

    let searchResult = "";
    let dbResult = "";
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("search_orders", {
          filter: { tier: "VIP", requiredTags: ["urgent", "overseas"], minAmount: 1000 },
        }),
      ]),
      (ctx) => {
        const results = ctx.messages.filter((m) => m.role === "toolResult");
        searchResult = contentText(results[0]!.content);
        return fauxAssistantMessage([fauxToolCall("describe_order_schema", {})]);
      },
      fauxAssistantMessage([
        fauxToolCall("query_orders_by_column", { column: "status", value: "PENDING" }),
      ]),
      (ctx) => {
        const results = ctx.messages.filter((m) => m.role === "toolResult");
        dbResult = contentText(results[results.length - 1]!.content);
        return fauxAssistantMessage("VIP 海外加急订单是 ORD-1001，待处理订单是 ORD-1004。");
      },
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
      customTools: [createOrderSearchTool(), ...createOrderDatabaseTools()],
    });

    try {
      await session.prompt("先查 VIP 海外加急大额订单，再查所有待处理订单");
      assert.ok(searchResult.includes("ORD-1001"));
      assert.ok(!searchResult.includes("ORD-1003"));
      assert.ok(dbResult.includes("ORD-1004"));
      assert.equal(faux.state.callCount, 4);
    } finally {
      session.dispose();
    }
  });
});
