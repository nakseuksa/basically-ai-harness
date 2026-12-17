import type { VerifyResult } from "../../init/index.js";
import type { StoppedBy, TaskExecutionResult } from "../../kernel/index.js";

export interface AgentEvalCase {
  readonly id: string;
  readonly description: string;
  readonly run: (signal: AbortSignal) => Promise<TaskExecutionResult>;
  readonly verify: (result: TaskExecutionResult) => VerifyResult;
  readonly maxAllowedIterations: number;
  readonly timeoutMs?: number;
}

export interface AgentEvalCaseOutcome {
  readonly id: string;
  readonly verified: boolean;
  readonly withinBudget: boolean;
  readonly passed: boolean;
  readonly iterations: number;
  readonly toolErrors: number;
  readonly stoppedBy: StoppedBy | "error";
  readonly reason: string;
}

export interface AgentEvalReport {
  readonly outcomes: readonly AgentEvalCaseOutcome[];
  readonly passedCount: number;
  readonly total: number;
  readonly passRate: number;
  readonly avgIterations: number;
  readonly totalToolErrors: number;
  readonly guardrailTrips: number;
  readonly summaryTable: string;
}

async function runCaseWithTimeout(
  fn: (signal: AbortSignal) => Promise<TaskExecutionResult>,
  timeoutMs?: number
): Promise<TaskExecutionResult> {
  const controller = new AbortController();
  if (!timeoutMs || timeoutMs <= 0) {
    return fn(controller.signal);
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort(`Eval case timed out after ${timeoutMs}ms`);
          reject(new Error(`Eval case timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Agent trajectory regression suite (AUD-034):
 * Isolates single-case exceptions and timeouts (delivering AbortSignal on timeout)
 * so one failing case never aborts the rest of the regression suite.
 */
export async function evaluateAgentSuite(
  cases: readonly AgentEvalCase[]
): Promise<AgentEvalReport> {
  const outcomes: AgentEvalCaseOutcome[] = [];

  for (const c of cases) {
    try {
      const result = await runCaseWithTimeout(c.run, c.timeoutMs);
      const verify = c.verify(result);
      const toolErrors = result.trace
        .flatMap((i) => i.toolEvents)
        .filter((e) => e.isError).length;
      const withinBudget = result.iterations <= c.maxAllowedIterations;
      const passed = verify.passed && withinBudget;
      const reason = !verify.passed
        ? verify.reason
        : !withinBudget
        ? `Exceeded iteration budget (${result.iterations} > ${c.maxAllowedIterations})`
        : verify.reason;

      outcomes.push({
        id: c.id,
        verified: verify.passed,
        withinBudget,
        passed,
        iterations: result.iterations,
        toolErrors,
        stoppedBy: result.stoppedBy,
        reason,
      });
    } catch (err) {
      outcomes.push({
        id: c.id,
        verified: false,
        withinBudget: false,
        passed: false,
        iterations: 0,
        toolErrors: 0,
        stoppedBy: "error",
        reason: `Exception: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  const total = outcomes.length;
  const passedCount = outcomes.filter((o) => o.passed).length;
  const passRate = total === 0 ? 0 : passedCount / total;
  const avgIterations =
    total === 0
      ? 0
      : outcomes.reduce((s, o) => s + o.iterations, 0) / total;
  const totalToolErrors = outcomes.reduce((s, o) => s + o.toolErrors, 0);
  const guardrailTrips = outcomes.filter((o) => o.stoppedBy === "guardrail").length;

  const lines = [
    "caseId                     pass   iters  errs   stoppedBy  reason",
    "-".repeat(80),
    ...outcomes.map(
      (o) =>
        `${o.id.padEnd(26)} ${(o.passed ? "PASS" : "FAIL").padEnd(6)} ${String(
          o.iterations
        ).padEnd(6)} ${String(o.toolErrors).padEnd(6)} ${o.stoppedBy.padEnd(
          10
        )} ${o.reason}`
    ),
    `\nSummary: ${passedCount}/${total} passed (${Math.round(
      passRate * 100
    )}%) | avgIters=${avgIterations.toFixed(2)} | toolErrors=${totalToolErrors} | guardrailTrips=${guardrailTrips}`,
  ];

  return {
    outcomes,
    passedCount,
    total,
    passRate,
    avgIterations,
    totalToolErrors,
    guardrailTrips,
    summaryTable: lines.join("\n"),
  };
}
