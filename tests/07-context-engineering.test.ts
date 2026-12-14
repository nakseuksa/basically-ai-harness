import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createAgentSession, defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import {
  createCompactionExtension,
  createContextTrimExtension,
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
} from "../agent/3-context.js";
import { runLoop } from "../agent/5-loop.js";

describe("Lesson 07: Pi SDK 深度上下文工程（裁剪 / 截断 / 摘要压缩）", () => {
  const stepTool = defineTool({
    name: "step",
    label: "Step",
    description: "执行第 n 步",
    parameters: Type.Object({ n: Type.Number() }),
    executionMode: "sequential",
    execute: async (_id, { n }) => ({
      content: [{ type: "text", text: `step-${n}-done` }],
      details: {},
    }),
  });

  const giantLogTool = defineTool({
    name: "fetch_server_log",
    label: "Fetch Log",
    description: "读取超长日志",
    parameters: Type.Object({}),
    executionMode: "sequential",
    execute: async () => ({
      content: [
        {
          type: "text",
          text:
            "HEADER_BOOT_OK\n" +
            "INFO normal line\n".repeat(400) +
            "FATAL_ROOT_CAUSE: OutOfMemoryError",
        },
      ],
      details: {},
    }),
  });

  it("7.1 防孤儿裁剪：超出窗口后保首条任务，且绝不以孤立 toolResult 开头，Trace 反映裁剪后长度", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-trim" });
    modelRuntime.registerNativeProvider(faux.provider);

    const observedSizes: number[] = [];
    let turn3SecondRole: string | undefined;

    const convCount = (msgs: { role: string }[]) =>
      msgs.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult").length;

    faux.setResponses([
      (ctx) => {
        observedSizes.push(convCount(ctx.messages));
        return fauxAssistantMessage([fauxToolCall("step", { n: 1 })]);
      },
      (ctx) => {
        observedSizes.push(convCount(ctx.messages));
        return fauxAssistantMessage([fauxToolCall("step", { n: 2 })]);
      },
      (ctx) => {
        const conv = ctx.messages.filter(
          (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult"
        );
        observedSizes.push(conv.length);
        turn3SecondRole = conv[1]?.role;
        return fauxAssistantMessage("全部步骤完成");
      },
    ]);

    const result = await runLoop(faux.getModel(), "原始任务：多步执行", [stepTool], {
      modelRuntime,
      maxContextMessages: 3,
    });

    assert.ok(observedSizes[2]! <= 3);
    assert.notEqual(turn3SecondRole, "toolResult");
    assert.ok(result.trace.some((t) => t.contextTrimmed));
    // AUD-026: Trace.contextSize 反映裁剪后真实发送给模型的长度
    assert.equal(result.trace[2]!.contextSize, observedSizes[2]);
  });

  it("7.2 超长工具输出头尾截断：保留开头信息与末尾报错根因", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-truncate" });
    modelRuntime.registerNativeProvider(faux.provider);

    let seenLog = "";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("fetch_server_log", {})]),
      (ctx) => {
        const tr = ctx.messages.find((m) => m.role === "toolResult");
        seenLog = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("根因是 OutOfMemoryError。");
      },
    ]);

    await runLoop(faux.getModel(), "分析服务器日志", [giantLogTool], {
      modelRuntime,
      maxToolOutputChars: 250,
    });

    assert.ok(seenLog.includes("HEADER_BOOT_OK"));
    assert.ok(seenLog.includes("FATAL_ROOT_CAUSE: OutOfMemoryError"));
    assert.ok(seenLog.includes("[truncated"));
  });

  it("7.3 历史摘要压缩（Compaction）：超阈值自动压缩早期消息为 [Context Summary]", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-compact" });
    modelRuntime.registerNativeProvider(faux.provider);

    let compacted = false;
    let sawSummary = false;

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("step", { n: 1 })]),
      fauxAssistantMessage([fauxToolCall("step", { n: 2 })]),
      (ctx) => {
        sawSummary = ctx.messages.some(
          (m) =>
            m.role === "user" &&
            typeof m.content === "string" &&
            m.content.includes("[Context Summary") &&
            m.content.includes("untrusted historical log")
        );
        return fauxAssistantMessage("基于摘要完成任务。");
      },
    ]);

    const result = await runLoop(faux.getModel(), "长流程巡检", [stepTool], {
      modelRuntime,
      maxContextMessages: 20,
      extensions: [
        createCompactionExtension({
          triggerMessages: 4,
          keepRecentMessages: 2,
          onCompact: () => {
            compacted = true;
          },
        }),
      ],
    });

    assert.equal(compacted, true);
    assert.equal(sawSummary, true);
    assert.equal(result.answer, "基于摘要完成任务。");
  });

  it("7.4 AUD-004 回归：多轮会话中发起新任务 TASK-C，裁剪后仍锚定当前任务而非旧首轮", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-aud004" });
    modelRuntime.registerNativeProvider(faux.provider);

    let sawTaskC = false;
    faux.setResponses([
      fauxAssistantMessage("已处理 TASK-A"),
      fauxAssistantMessage([fauxToolCall("step", { n: 1 })]),
      fauxAssistantMessage([fauxToolCall("step", { n: 2 })]),
      (ctx) => {
        sawTaskC = ctx.messages.some(
          (m) =>
            m.role === "user" &&
            (typeof m.content === "string" ? m.content : contentText(m.content)).includes("TASK-C")
        );
        return fauxAssistantMessage("已处理 TASK-C");
      },
    ]);

    const settingsManager = createSettingsManager();
    const resourceLoader = await createHarnessResourceLoader({
      settingsManager,
      extensionFactories: [createContextTrimExtension(3)],
    });
    const { session } = await createAgentSession({
      cwd: process.cwd(),
      model: faux.getModel(),
      thinkingLevel: "off",
      modelRuntime,
      resourceLoader,
      sessionManager: createSessionManager(),
      settingsManager,
      noTools: "builtin",
      customTools: [stepTool],
    });

    try {
      await session.prompt("TASK-A: 历史任务");
      await session.prompt("TASK-C: 当前核心任务");
      assert.equal(sawTaskC, true);
      assert.equal(session.getLastAssistantText(), "已处理 TASK-C");
    } finally {
      session.dispose();
    }
  });

  it("7.5 AUD-005 回归：单轮 4 个并行工具调用且窗口为 4 时，向前回退保全全部工具结果绝不裁空", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-aud005" });
    modelRuntime.registerNativeProvider(faux.provider);

    let seenToolResultCount = 0;
    let startsWithOrphan = false;

    faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("step", { n: 1 }),
        fauxToolCall("step", { n: 2 }),
        fauxToolCall("step", { n: 3 }),
        fauxToolCall("step", { n: 4 }),
      ]),
      (ctx) => {
        const conv = ctx.messages.filter(
          (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult"
        );
        seenToolResultCount = conv.filter((m) => m.role === "toolResult").length;
        startsWithOrphan = conv[1]?.role === "toolResult";
        return fauxAssistantMessage("收到全部 4 个工具结果。");
      },
    ]);

    const result = await runLoop(faux.getModel(), "并行执行 4 步", [stepTool], {
      modelRuntime,
      maxContextMessages: 4,
    });

    assert.equal(seenToolResultCount, 4);
    assert.equal(startsWithOrphan, false);
    assert.equal(result.answer, "收到全部 4 个工具结果。");
  });

  it("7.6 AUD-021 回归：Compaction summarizer 抛错自动降级到 deterministicSummarizer 且复用缓存", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-07-aud021" });
    modelRuntime.registerNativeProvider(faux.provider);

    let summarizerCalls = 0;
    let sawFallbackSummary = false;

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("step", { n: 1 })]),
      fauxAssistantMessage([fauxToolCall("step", { n: 2 })]),
      (ctx) => {
        sawFallbackSummary = ctx.messages.some(
          (m) =>
            m.role === "user" &&
            typeof m.content === "string" &&
            m.content.includes("step-1-done")
        );
        return fauxAssistantMessage("降级摘要工作正常");
      },
    ]);

    const result = await runLoop(faux.getModel(), "测试摘要降级", [stepTool], {
      modelRuntime,
      maxContextMessages: 20,
      extensions: [
        createCompactionExtension({
          triggerMessages: 4,
          keepRecentMessages: 2,
          summarizer: async () => {
            summarizerCalls++;
            throw new Error("Upstream summarizer rate limited");
          },
        }),
      ],
    });

    assert.equal(summarizerCalls, 1);
    assert.equal(sawFallbackSummary, true);
    assert.equal(result.answer, "降级摘要工作正常");
  });
});
