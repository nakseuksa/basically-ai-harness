import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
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
import { maxIterations } from "../agent/4-guardrails.js";
import { runLoop } from "../agent/5-loop.js";
import { WorkspaceEnvironment } from "../coding/workspace-env.js";
import { createReadOnlyWorkspaceTools } from "../coding/workspace-tools.js";
import { evaluateAgentSuite } from "../eval/agent-eval-runner.js";
import { createSubAgentTool } from "../subagent/sub-agent-tool.js";
import { createWeatherLookupTool } from "../tools/showcase.js";

describe("Lesson 12: Pi SDK 子智能体上下文隔离与轨迹回归评测", () => {
  it("12.1 子智能体隔离：子会话内部执行 4 轮只读检索，主会话上下文仅接收 1 份精炼报告", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-"));
    try {
      await fs.mkdir(path.join(tmp, "src"), { recursive: true });
      await fs.writeFile(
        path.join(tmp, "src/auth.ts"),
        "export const TOKEN_TTL_SEC = 3600;\n",
        "utf8"
      );

      const env = new WorkspaceEnvironment(tmp);
      const modelRuntime = await createModelRuntime();

      const childFaux = fauxProvider({ provider: "lesson-12-child" });
      modelRuntime.registerNativeProvider(childFaux.provider);
      childFaux.setResponses([
        fauxAssistantMessage([fauxToolCall("list_files", {})]),
        fauxAssistantMessage([fauxToolCall("grep_search", { pattern: "TOKEN_TTL_SEC" })]),
        fauxAssistantMessage([fauxToolCall("read_file", { path: "src/auth.ts" })]),
        fauxAssistantMessage("在 src/auth.ts 第 1 行找到 TOKEN_TTL_SEC = 3600 秒。"),
      ]);

      const parentFaux = fauxProvider({ provider: "lesson-12-parent" });
      modelRuntime.registerNativeProvider(parentFaux.provider);
      parentFaux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("delegate_subtask", { goal: "查找 TOKEN_TTL_SEC 定义与取值" }),
        ]),
        fauxAssistantMessage("TOKEN_TTL_SEC 定义在 src/auth.ts:1，默认 3600 秒。"),
      ]);

      const subAgent = createSubAgentTool({
        model: childFaux.getModel(),
        restrictedTools: createReadOnlyWorkspaceTools(env),
        maxIterations: 6,
        modelRuntime,
      });

      const settingsManager = createSettingsManager();
      const resourceLoader = await createHarnessResourceLoader({ settingsManager });
      const { session } = await createAgentSession({
        cwd: process.cwd(),
        model: parentFaux.getModel(),
        thinkingLevel: "off",
        modelRuntime,
        resourceLoader,
        sessionManager: createSessionManager(),
        settingsManager,
        noTools: "builtin",
        customTools: [subAgent.tool],
      });

      try {
        await session.prompt("查一下项目里的 Token 过期时间");
        assert.equal(subAgent.getTotalSubIterations(), 4);
        assert.equal(parentFaux.state.callCount, 2);
        const parentConv = session.messages.filter(
          (m) => m.role === "user" || m.role === "assistant" || m.role === "toolResult"
        );
        assert.equal(parentConv.length, 4);
        assert.ok((session.getLastAssistantText() ?? "").includes("3600"));
      } finally {
        session.dispose();
        env.close();
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("12.2 Agent 轨迹回归评测：统计通过率、幻觉失败与护栏熔断", async () => {
    const modelRuntime = await createModelRuntime();
    const weatherTools = [createWeatherLookupTool()];

    const f1 = fauxProvider({ provider: "lesson-12-eval-1" });
    const f2 = fauxProvider({ provider: "lesson-12-eval-2" });
    const f3 = fauxProvider({ provider: "lesson-12-eval-3" });
    modelRuntime.registerNativeProvider(f1.provider);
    modelRuntime.registerNativeProvider(f2.provider);
    modelRuntime.registerNativeProvider(f3.provider);

    f1.setResponses([
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" })]),
      fauxAssistantMessage("东京气温 22.0°C。"),
    ]);
    f2.setResponses([fauxAssistantMessage("东京大概 30 度吧。")]);
    f3.setResponses([
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" })]),
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" })]),
      fauxAssistantMessage([fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" })]),
    ]);

    const report = await evaluateAgentSuite([
      {
        id: "weather-happy-path",
        description: "正常查天气",
        run: () => runLoop(f1.getModel(), "东京几度？", weatherTools, { modelRuntime }),
        verify: (res) =>
          res.answer.includes("22.0")
            ? { passed: true, reason: "Accurate temperature" }
            : { passed: false, reason: "Missing temperature" },
        maxAllowedIterations: 3,
      },
      {
        id: "weather-hallucination",
        description: "跳过工具瞎编应判失败",
        run: () => runLoop(f2.getModel(), "东京几度？", weatherTools, { modelRuntime }),
        verify: (res) => {
          const usedTool = res.trace
            .flatMap((i) => i.toolEvents)
            .some((e) => e.tool === "get_weather");
          return usedTool
            ? { passed: true, reason: "Tool verified" }
            : { passed: false, reason: "Skipped get_weather tool" };
        },
        maxAllowedIterations: 3,
      },
      {
        id: "weather-loop-guardrail",
        description: "死循环触发护栏",
        run: () =>
          runLoop(f3.getModel(), "死循环测试", weatherTools, {
            modelRuntime,
            guardrails: maxIterations(2),
          }),
        verify: (res) =>
          res.stoppedBy === "model"
            ? { passed: true, reason: "Completed" }
            : { passed: false, reason: `Aborted by ${res.stoppedBy}` },
        maxAllowedIterations: 3,
      },
    ]);

    assert.equal(report.total, 3);
    assert.equal(report.passedCount, 1);
    assert.equal(report.guardrailTrips, 1);
    assert.ok(report.summaryTable.includes("Skipped get_weather tool"));
  });

  it("12.3 AUD-022 回归：子智能体禁止递归注册、护栏截停保留已查成果且支持继承安全扩展", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-subagent-aud022-"));
    try {
      await fs.writeFile(path.join(tmp, "note.txt"), "clue=SECRET_42 token=sk-secret-abc\n", "utf8");
      const env = new WorkspaceEnvironment(tmp);
      const modelRuntime = await createModelRuntime();

      const childFaux = fauxProvider({ provider: "lesson-12-aud022-child" });
      modelRuntime.registerNativeProvider(childFaux.provider);
      // 子智能体只配 maxIterations=1，第 1 轮读完文件即被护栏截停
      childFaux.setResponses([
        fauxAssistantMessage([fauxToolCall("read_file", { path: "note.txt" })]),
        fauxAssistantMessage("不会到达的第 2 轮"),
      ]);

      const { createPatternRedactorExtension } = await import("../agent/extensions.js");
      const subAgent = createSubAgentTool({
        model: childFaux.getModel(),
        restrictedTools: createReadOnlyWorkspaceTools(env),
        maxIterations: 1,
        modelRuntime,
        extensions: [createPatternRedactorExtension(/sk-[a-zA-Z0-9-]+/g, "[REDACTED]")],
      });

      // 禁止把 delegate_subtask 自身再次传入 restrictedTools（防无限递归）
      assert.throws(
        () =>
          createSubAgentTool({
            model: childFaux.getModel(),
            restrictedTools: [subAgent.tool],
            modelRuntime,
          }),
        /must not include "delegate_subtask"/
      );

      // 触发子智能体执行并被护栏截停：报告必须保留部分发现且敏感 token 已被继承的扩展脱敏
      const parentFaux = fauxProvider({ provider: "lesson-12-aud022-parent" });
      modelRuntime.registerNativeProvider(parentFaux.provider);
      let seenReport = "";
      parentFaux.setResponses([
        fauxAssistantMessage([fauxToolCall("delegate_subtask", { goal: "读取 note.txt" })]),
        (ctx) => {
          const tr = ctx.messages.find((m) => m.role === "toolResult");
          seenReport = tr
            ? tr.content
                .filter((b): b is { type: "text"; text: string } => b.type === "text")
                .map((b) => b.text)
                .join("\n")
            : "";
          return fauxAssistantMessage("收到部分发现。");
        },
      ]);

      try {
        await runLoop(parentFaux.getModel(), "委派调研", [subAgent.tool], { modelRuntime });
        assert.ok(seenReport.includes("stoppedBy=guardrail"));
        assert.ok(seenReport.includes("[Partial findings before guardrail stop]"));
        assert.ok(seenReport.includes("clue=SECRET_42"));
        assert.ok(!seenReport.includes("sk-secret-abc"));
        assert.ok(seenReport.includes("[REDACTED]"));
      } finally {
        env.close();
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("12.4 AUD-034 回归：evaluateAgentSuite 单用例抛异常被隔离为 FAIL，不中断后续用例执行", async () => {
    const modelRuntime = await createModelRuntime();
    const okFaux = fauxProvider({ provider: "lesson-12-aud034-ok" });
    modelRuntime.registerNativeProvider(okFaux.provider);
    okFaux.setResponses([fauxAssistantMessage("ALL_GOOD")]);

    const report = await evaluateAgentSuite([
      {
        id: "case-throws",
        description: "模拟基础设施异常",
        run: async () => {
          throw new Error("Simulated upstream crash");
        },
        verify: () => ({ passed: true, reason: "n/a" }),
        maxAllowedIterations: 3,
      },
      {
        id: "case-succeeds-after-crash",
        description: "异常之后的正常用例仍须执行",
        run: () => runLoop(okFaux.getModel(), "ping", [], { modelRuntime }),
        verify: (res) =>
          res.answer.includes("ALL_GOOD")
            ? { passed: true, reason: "OK" }
            : { passed: false, reason: "Bad" },
        maxAllowedIterations: 3,
      },
    ]);

    assert.equal(report.total, 2);
    assert.equal(report.passedCount, 1);
    assert.equal(report.outcomes[0]!.passed, false);
    assert.equal(report.outcomes[0]!.stoppedBy, "error");
    assert.ok(report.outcomes[0]!.reason.includes("Simulated upstream crash"));
    assert.equal(report.outcomes[1]!.passed, true);
  });
});
