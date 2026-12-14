import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../agent/2-model.js";
import {
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
} from "../agent/3-context.js";
import {
  createCalculatorTool,
  createDynamicApiTool,
  createExchangeRateTool,
} from "../tools/dynamic-factory.js";
import { createWeatherLookupTool } from "../tools/showcase.js";

describe("Lesson 04: 动态工具、单轮多工具批量调用与错误自愈", () => {
  it("4.1 运行期动态 Schema 工具工厂", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-04-dynamic" });
    modelRuntime.registerNativeProvider(faux.provider);

    const fetchIssue = createDynamicApiTool({
      name: "fetch_issue",
      description: "查询仓库 Issue 详情",
      stringParams: { repo: "owner/repo", issueNumber: "Issue 编号" },
      handler: ({ repo, issueNumber }) =>
        `Issue #${issueNumber} in ${repo}: [OPEN] Fix context trimming`,
    });

    let seen = "";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("fetch_issue", { repo: "acme/harness", issueNumber: "42" })]),
      (ctx) => {
        const tr = ctx.messages.find((m) => m.role === "toolResult");
        seen = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("Issue #42 状态为 OPEN。");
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
      customTools: [fetchIssue],
    });

    try {
      await session.prompt("查 acme/harness 42 号 Issue");
      assert.ok(seen.includes("Fix context trimming"));
      assert.equal(session.getLastAssistantText(), "Issue #42 状态为 OPEN。");
    } finally {
      session.dispose();
    }
  });

  it("4.2 单轮多工具批量调用：一次回复并发请求 3 个工具，精确对齐回传全部结果", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-04-batch" });
    modelRuntime.registerNativeProvider(faux.provider);

    let resultTexts: string[] = [];
    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
        fauxToolCall("get_weather", { city: "London", unit: "CELSIUS" }),
        fauxToolCall("convert_currency", { amount: 100, from: "USD", to: "JPY" }),
      ]),
      (ctx) => {
        resultTexts = ctx.messages
          .filter((m) => m.role === "toolResult")
          .map((m) => contentText(m.content));
        return fauxAssistantMessage("东京 22°C、伦敦 13°C，100 USD ≈ 15000 JPY。");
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
      customTools: [createWeatherLookupTool(), createExchangeRateTool()],
    });

    try {
      await session.prompt("同时查东京伦敦气温并换算 100 美元到日元");
      assert.equal(resultTexts.length, 3);
      assert.ok(resultTexts.some((t) => t.includes("Tokyo: 22.0°C")));
      assert.ok(resultTexts.some((t) => t.includes("London: 13.0°C")));
      assert.ok(resultTexts.some((t) => t.includes("15000.00 JPY")));
      assert.equal(faux.state.callCount, 2);
    } finally {
      session.dispose();
    }
  });

  it("4.3 工具异常自恢复：除零抛错自动转为 isError=true 的反馈触发模型重试", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-04-recovery" });
    modelRuntime.registerNativeProvider(faux.provider);

    let sawError = false;
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 0 })]),
      (ctx) => {
        sawError = ctx.messages.some(
          (m) => m.role === "toolResult" && m.isError && contentText(m.content).includes("除数不能为 0")
        );
        return fauxAssistantMessage([fauxToolCall("divide", { a: 10, b: 2 })]);
      },
      fauxAssistantMessage("修正除数后结果是 5。"),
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
      customTools: [createCalculatorTool()],
    });

    try {
      await session.prompt("做除法，出错请换非零除数重试");
      assert.equal(sawError, true);
      assert.equal(session.getLastAssistantText(), "修正除数后结果是 5。");
      assert.equal(faux.state.callCount, 3);
    } finally {
      session.dispose();
    }
  });
});
