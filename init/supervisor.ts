import type { ModelRef } from "../arch/index.js";
import { summarizeTrace } from "../audit/index.js";
import type { KernelToolDefinition, ResourceTable } from "../drivers/index.js";
import {
  createRootTask,
  executeTask,
  exitTask,
  type AgentTask,
  type CreateTaskOptions,
  type TaskExecutionResult,
} from "../kernel/index.js";
import { KernelError } from "../lib/errno.js";
import type { ComputeRuntime, ResolveOptions } from "../topology/index.js";

export interface VerifyResult {
  readonly passed: boolean;
  readonly reason: string;
}

export interface AttemptSetupContext {
  readonly attempt: number;
  readonly runtime: ComputeRuntime;
  readonly task: AgentTask;
}

export interface AttemptSetupResult<TState = unknown> {
  readonly tools: readonly KernelToolDefinition[];
  readonly state?: TState;
}

export interface SupervisedOptions<TState = unknown> {
  readonly runtime: ComputeRuntime;
  readonly model: ModelRef;
  readonly prompt: string;
  readonly maxAttempts?: number;
  readonly taskOptions?: CreateTaskOptions;
  /** Optional job-scoped resources borrowed by each attempt and closed after final verification. */
  readonly jobResources?: ResourceTable;
  readonly setupAttempt: (
    ctx: AttemptSetupContext
  ) => Promise<AttemptSetupResult<TState>> | AttemptSetupResult<TState>;
  readonly verify?: (
    exec: TaskExecutionResult,
    state: TState | undefined
  ) => Promise<VerifyResult> | VerifyResult;
  readonly resolveOptions?: ResolveOptions;
  readonly cwd?: string;
}

export interface SupervisedResult extends TaskExecutionResult {
  readonly task: string;
  readonly model: string;
  readonly attempts: number;
  readonly verification: VerifyResult | null;
}

/**
 * AUD-015: Inject previous verification failure reason and compact tool trajectory summary
 * into the next supervised retry attempt.
 */
export function buildAttemptTask(
  originalTask: string,
  attempt: number,
  lastFailureReason: string | null,
  lastTraceSummary?: string | null
): string {
  if (attempt <= 1 || !lastFailureReason) {
    return originalTask;
  }
  const traceBlock = lastTraceSummary
    ? `\nSummary of actions taken in Attempt ${attempt - 1}:\n${lastTraceSummary}`
    : "";
  return `${originalTask}

[Harness Verification Feedback from Attempt ${attempt - 1}]
Your previous attempt failed verification: ${lastFailureReason}${traceBlock}
You MUST address this failure explicitly using the available tools instead of guessing.`;
}

/**
 * PID 1 process supervisor (init/supervisor.ts):
 * Unifies the "execute -> semantic verify -> diagnostic feedback retry" closed loop
 * across browser harnesses, coding sandboxes, and custom userland agents.
 *
 * - Reuses the same ComputeRuntime across attempts (AUD-035).
 * - Supports both job-scoped resources (e.g., WorkspaceDevice persisting across retries)
 *   and per-attempt owned resources (e.g., fresh BrowserDevice kept open through verify()
 *   so verifiers can inspect live DOM/device state, then deterministically closed in finally).
 */
export async function runSupervised<TState = unknown>(
  options: SupervisedOptions<TState>
): Promise<SupervisedResult> {
  const rawMax = options.maxAttempts ?? 1;
  if (
    typeof rawMax !== "number" ||
    !Number.isFinite(rawMax) ||
    !Number.isInteger(rawMax) ||
    rawMax < 1
  ) {
    throw new KernelError(
      "EINVAL",
      `Invalid maxAttempts: expected positive integer >= 1, got ${String(rawMax)}.`
    );
  }
  const maxAttempts = rawMax;
  let lastFailureReason: string | null = null;
  let lastTraceSummary: string | null = null;
  let jobPrimaryError: unknown = undefined;

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const effectivePrompt = buildAttemptTask(
        options.prompt,
        attempt,
        lastFailureReason,
        lastTraceSummary
      );

      const attemptTask = createRootTask(options.taskOptions);
      if (options.jobResources) {
        attemptTask.resources.borrowFrom(options.jobResources);
      }

      let attemptFinalState: "completed" | "aborted" | "failed" = "failed";
      let attemptPrimaryError: unknown = undefined;
      let current: SupervisedResult | null = null;

      try {
        const setup = await options.setupAttempt({
          attempt,
          runtime: options.runtime,
          task: attemptTask,
        });

        const exec = await executeTask({
          runtime: options.runtime,
          model: options.model,
          prompt: effectivePrompt,
          tools: setup.tools,
          task: attemptTask,
          cwd: options.cwd,
          resolveOptions: options.resolveOptions,
          autoExit: false,
        });

        attemptFinalState =
          exec.stoppedBy === "model" || exec.stoppedBy === "success"
            ? "completed"
            : "aborted";

        // Verify while attempt-owned devices (e.g. BrowserDevice) are still open for live inspection
        const verification = options.verify
          ? await options.verify(exec, setup.state)
          : null;

        const modelLabel = `${exec.resolvedCpu.providerId}/${exec.resolvedCpu.wireModelId}`;
        current = {
          ...exec,
          task: options.prompt,
          model: modelLabel,
          attempts: attempt,
          verification,
        };
      } catch (err) {
        attemptFinalState = "failed";
        attemptPrimaryError = err;
        throw err;
      } finally {
        try {
          await exitTask(attemptTask, attemptFinalState);
        } catch (exitErr) {
          if (attemptPrimaryError === undefined) {
            throw exitErr;
          }
        }
      }

      if (
        !current.verification ||
        current.verification.passed ||
        attempt === maxAttempts
      ) {
        return current;
      }

      lastFailureReason = current.verification.reason;
      lastTraceSummary = summarizeTrace(current.trace);
    }

    throw new Error("Supervisor finished without producing a result");
  } catch (err) {
    jobPrimaryError = err;
    throw err;
  } finally {
    if (options.jobResources) {
      try {
        await options.jobResources.releaseAll();
      } catch (releaseErr) {
        if (jobPrimaryError === undefined) {
          throw releaseErr;
        }
      }
    }
  }
}
