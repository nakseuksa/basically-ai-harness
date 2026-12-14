import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  getCurrentSystemPrompt,
} from "@earendil-works/pi-ai";
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../agent/2-model.js";
import {
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
} from "../agent/3-context.js";

describe("Lesson 02: Pi SDK 有状态 AgentSession 与隔离配置", () => {
  it("2.1 标准生命周期：createAgentSession -> prompt -> getLastAssistantText -> dispose", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-02-basic" });
    modelRuntime.registerNativeProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage("Pi SDK 通过 createAgentSession 管理多轮状态与事件流。"),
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
      noTools: "all",
    });

    try {
      await session.prompt("一句话说明 Pi SDK 会话的作用");
      assert.equal(
        session.getLastAssistantText(),
        "Pi SDK 通过 createAgentSession 管理多轮状态与事件流。"
      );
      const turns = session.messages.filter(
        (m) => m.role === "user" || m.role === "assistant"
      );
      assert.equal(turns.length, 2);
    } finally {
      session.dispose();
    }
  });

  it("2.2 多轮记忆与自定义 SystemPrompt 精确注入", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-02-memory" });
    modelRuntime.registerNativeProvider(faux.provider);

    let seenSystemPrompt = "";
    let seenUsers: string[] = [];

    faux.setResponses([
      (ctx) => {
        seenSystemPrompt = getCurrentSystemPrompt(ctx.messages);
        return fauxAssistantMessage("好的，我记住你叫小明了。Arrr!");
      },
      (ctx) => {
        seenUsers = ctx.messages
          .filter((m) => m.role === "user")
          .map((m) =>
            typeof m.content === "string" ? m.content : contentText(m.content)
          );
        return fauxAssistantMessage("你叫小明。Arrr!");
      },
    ]);

    const piratePrompt = "你是海盗助手，每句话结尾都加 Arrr!";
    const settingsManager = createSettingsManager();
    const resourceLoader = await createHarnessResourceLoader({
      systemPrompt: piratePrompt,
      settingsManager,
    });

    const { session } = await createAgentSession({
      cwd: process.cwd(),
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: createSessionManager(),
      settingsManager,
      noTools: "all",
    });

    try {
      await session.prompt("我叫小明");
      await session.prompt("我叫什么名字？");
      assert.ok(seenSystemPrompt.includes(piratePrompt));
      assert.deepEqual(seenUsers, ["我叫小明", "我叫什么名字？"]);
      assert.equal(session.getLastAssistantText(), "你叫小明。Arrr!");
    } finally {
      session.dispose();
    }
  });
});
