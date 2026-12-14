import type { Api, Model } from "@earendil-works/pi-ai";
import {
  defineTool,
  type ExtensionFactory,
  type ModelRuntime,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  combineGuardrails,
  maxConsecutiveToolErrors,
  maxIterations,
  maxMessages,
} from "../agent/4-guardrails.js";
import { runLoop, type LoopResult } from "../agent/5-loop.js";

const SUB_AGENT_TOOL_NAME = "delegate_subtask";

function extractPartialFindings(subResult: LoopResult): string {
  const findings = subResult.trace
    .flatMap((iter) => iter.toolEvents)
    .filter((e) => !e.isError && e.result.trim().length > 0)
    .slice(-2)
    .map((e) => `- ${e.tool}: ${e.result.trim().slice(0, 300)}`);
  return findings.length > 0
    ? `\n[Partial findings before guardrail stop]\n${findings.join("\n")}`
    : "";
}

/**
 * v12 Pi SDK 子智能体上下文隔离（Sub-Agent Context Isolation）：
 * 将独立会话 + 只读工具白名单 + 独立护栏的 `runLoop` 包装成主智能体的一个普通工具 `delegate_subtask`。
 *
 * 审计加固（AUD-022）：
 * - 构造期阻断将 `delegate_subtask` 自身传入 `restrictedTools`，防止无限递归；
 * - 支持透传安全扩展（如脱敏/门禁）到子会话；
 * - 子智能体被护栏截停时，从 trace 保留最近 2 条有效工具发现，避免调研成果全部丢失。
 */
export function createSubAgentTool(options: {
  model: string | Model<Api>;
  restrictedTools: ToolDefinition[];
  maxIterations?: number;
  modelRuntime?: ModelRuntime;
  extensions?: ExtensionFactory[];
}) {
  if (options.restrictedTools.some((t) => t.name === SUB_AGENT_TOOL_NAME)) {
    throw new Error(
      `Security violation: sub-agent restrictedTools must not include "${SUB_AGENT_TOOL_NAME}" (prevents recursive delegation).`
    );
  }

  let totalSubIterations = 0;

  const tool = defineTool({
    name: SUB_AGENT_TOOL_NAME,
    label: "Delegate Subtask",
    description:
      "将只读调研或代码检索子任务委派给隔离的子智能体执行，仅返回精炼结论以保持主上下文整洁。",
    parameters: Type.Object({
      goal: Type.String({ description: "交给子智能体的调研目标" }),
    }),
    executionMode: "sequential",
    execute: async (_id, { goal }) => {
      const subResult = await runLoop(options.model, goal, options.restrictedTools, {
        systemPrompt:
          "You are a focused read-only research sub-agent. Return a concise summary with exact file paths and line numbers.",
        modelRuntime: options.modelRuntime,
        extensions: options.extensions,
        guardrails: combineGuardrails(
          maxIterations(options.maxIterations ?? 6),
          maxMessages(20),
          maxConsecutiveToolErrors(3)
        ),
      });
      totalSubIterations += subResult.iterations;
      const partial =
        subResult.stoppedBy === "guardrail" ? extractPartialFindings(subResult) : "";
      const report = `[SubAgent Report | ${subResult.iterations} steps | stoppedBy=${subResult.stoppedBy}]\n${subResult.answer}${partial}`;
      return {
        content: [{ type: "text", text: report }],
        details: { iterations: subResult.iterations, stoppedBy: subResult.stoppedBy },
      };
    },
  });

  return {
    tool,
    getTotalSubIterations: () => totalSubIterations,
  };
}
