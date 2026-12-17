import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ModelRef } from "../../arch/index.js";
import {
  attachToolCapabilities,
  type KernelToolDefinition,
} from "../../drivers/index.js";
import { KernelError } from "../../lib/errno.js";
import {
  READ_ONLY_CAPABILITIES,
  type CapabilityMask,
  type SecurityPolicy,
} from "../../security/index.js";
import type { ComputeRuntime } from "../../topology/index.js";
import { executeTask } from "../exec/executor.js";
import { cloneTask, createRootTask } from "../task/lifecycle.js";
import type { AgentTask } from "../task/task.js";
import { formatSubAgentReport } from "./channel.js";

export const SUB_AGENT_TOOL_NAME = "delegate_subtask";

export interface DelegateSubtaskOptions {
  readonly runtime: ComputeRuntime;
  readonly model: ModelRef;
  readonly restrictedTools: readonly KernelToolDefinition[];
  readonly parentTask?: AgentTask;
  readonly maxIterations?: number;
  readonly maxMessages?: number;
  readonly maxConsecutiveToolErrors?: number;
  readonly capabilityMask?: CapabilityMask;
  readonly securityPolicies?: readonly SecurityPolicy[];
  readonly systemPrompt?: string;
}

export interface DelegateSubtaskHandle {
  readonly tool: KernelToolDefinition;
  getTotalSubIterations(): number;
}

/**
 * Isolated sub-agent delegation syscall (AUD-022):
 * - Rejects passing delegate_subtask in restrictedTools at construction time.
 * - Enforces structural maxSubagentDepth via cloneTask() and monotonic READ_ONLY_CAPABILITIES ceiling.
 * - Inherits parent SecurityGate policies (redactors/gates) so sub-agents cannot bypass security boundaries.
 * - Returns bounded IPC report preserving partial findings when stopped by guardrails.
 */
export function createDelegateSubtaskTool(
  options: DelegateSubtaskOptions
): DelegateSubtaskHandle {
  if (options.restrictedTools.some((t) => t.name === SUB_AGENT_TOOL_NAME)) {
    throw new KernelError(
      "EPERM",
      `Security violation: sub-agent restrictedTools must not include "${SUB_AGENT_TOOL_NAME}" (prevents recursive delegation).`
    );
  }

  let totalSubIterations = 0;

  const tool = attachToolCapabilities(
    defineTool({
      name: SUB_AGENT_TOOL_NAME,
      label: "Delegate Subtask",
      description:
        "将只读调研或代码检索子任务委派给隔离的子智能体执行，仅返回精炼结论以保持主上下文整洁。",
      parameters: Type.Object({
        goal: Type.String({ description: "交给子智能体的调研目标" }),
      }),
      executionMode: "sequential",
      execute: async (_id, { goal }) => {
        const subSystemPrompt =
          options.systemPrompt ??
          "You are a focused read-only research sub-agent. Return a concise summary with exact file paths and line numbers.";

        const childTask = options.parentTask
          ? cloneTask(options.parentTask, {
              capabilityMask: options.capabilityMask ?? READ_ONLY_CAPABILITIES,
              extraSecurityPolicies: options.securityPolicies,
              limits: {
                maxIterations: options.maxIterations ?? 6,
                maxMessages: options.maxMessages ?? 20,
                maxConsecutiveToolErrors: options.maxConsecutiveToolErrors ?? 3,
              },
              mm: {
                systemPrompt: subSystemPrompt,
                maxContextMessages: options.maxMessages ?? 20,
              },
            })
          : createRootTask({
              capabilities: options.capabilityMask ?? READ_ONLY_CAPABILITIES,
              securityPolicies: options.securityPolicies,
              limits: {
                maxIterations: options.maxIterations ?? 6,
                maxMessages: options.maxMessages ?? 20,
                maxConsecutiveToolErrors: options.maxConsecutiveToolErrors ?? 3,
                maxSubagentDepth: 0,
              },
              mm: {
                systemPrompt: subSystemPrompt,
                maxContextMessages: options.maxMessages ?? 20,
              },
            });

        const subResult = await executeTask({
          runtime: options.runtime,
          model: options.model,
          prompt: goal,
          tools: options.restrictedTools,
          task: childTask,
          parentTask: options.parentTask,
        });

        totalSubIterations += subResult.iterations;
        const report = formatSubAgentReport(subResult);
        return {
          content: [{ type: "text", text: report }],
          details: {
            iterations: subResult.iterations,
            stoppedBy: subResult.stoppedBy,
            taskId: subResult.taskId,
            traceId: subResult.traceId,
          },
        };
      },
    }),
    ["task:delegate"]
  );

  return {
    tool,
    getTotalSubIterations: () => totalSubIterations,
  };
}
