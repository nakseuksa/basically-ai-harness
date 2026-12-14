import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createModelRuntime } from "../agent/2-model.js";
import { defaultGuardrails, type GuardrailFn } from "../agent/4-guardrails.js";
import { runLoop, type LoopResult } from "../agent/5-loop.js";
import {
  buildAttemptTask,
  summarizeTrace,
  type VerifyResult,
} from "../agent/6-harness.js";
import { WorkspaceEnvironment } from "./workspace-env.js";
import { createWorkspaceTools } from "./workspace-tools.js";

export type CodingResult = LoopResult & {
  attempts: number;
  verification: VerifyResult | null;
};

export async function runCodingHarness(options: {
  workspaceRoot: string;
  task: string;
  model: string | Model<Api>;
  verify?: (env: WorkspaceEnvironment) => Promise<VerifyResult> | VerifyResult;
  maxAttempts?: number;
  guardrails?: GuardrailFn;
  modelRuntime?: ModelRuntime;
}): Promise<CodingResult> {
  // AUD-035：跨 attempt 复用同一个 ModelRuntime
  const modelRuntime = options.modelRuntime ?? (await createModelRuntime());
  const maxAttempts = Math.max(1, options.maxAttempts ?? 1);
  let lastFailureReason: string | null = null;
  let lastTraceSummary: string | null = null;
  const env = new WorkspaceEnvironment(options.workspaceRoot);

  try {
    const tools = createWorkspaceTools(env);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const effectiveTask = buildAttemptTask(
        options.task,
        attempt,
        lastFailureReason,
        lastTraceSummary
      );
      const loopResult = await runLoop(options.model, effectiveTask, tools, {
        systemPrompt:
          "You are a disciplined software engineering agent operating inside a sandbox workspace. Inspect files before editing with replace_in_file.",
        guardrails: options.guardrails ?? defaultGuardrails,
        modelRuntime,
      });

      const verification = options.verify ? await options.verify(env) : null;
      const current: CodingResult = { ...loopResult, attempts: attempt, verification };
      if (!verification || verification.passed || attempt === maxAttempts) {
        return current;
      }
      lastFailureReason = verification.reason;
      lastTraceSummary = summarizeTrace(loopResult.trace);
    }
    throw new Error("CodingHarness finished without result");
  } finally {
    env.close();
  }
}
