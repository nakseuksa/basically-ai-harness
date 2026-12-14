import type { LoopResult } from "../agent/5-loop.js";
import type { VerifyResult } from "../agent/6-harness.js";

export type AgentEvalCase = {
  id: string;
  description: string;
  run: () => Promise<LoopResult>;
  verify: (result: LoopResult) => VerifyResult;
  maxAllowedIterations: number;
  timeoutMs?: number;
};

export type CaseOutcome = {
  id: string;
  verified: boolean;
  withinBudget: boolean;
  passed: boolean;
  iterations: number;
  toolErrors: number;
  stoppedBy: LoopResult["stoppedBy"] | "error";
  reason: string;
};

export type AgentEvalReport = {
  outcomes: CaseOutcome[];
  passedCount: number;
  total: number;
  passRate: number;
  avgIterations: number;
  totalToolErrors: number;
  guardrailTrips: number;
  summaryTable: string;
};

async function runWithOptionalTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs?: number
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) {
    return fn();
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Eval case timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * v12 Agent 轨迹回归评测引擎（将 v01 Eval 与 v05-v11 Agent Harness 合拢成持续演进闭环）。
 * AUD-034：单用例异常与超时隔离——任何用例抛错均记录为 FAIL，绝不中断整个回归套件。
 */
export async function evaluateAgentSuite(
  cases: AgentEvalCase[]
): Promise<AgentEvalReport> {
  const outcomes: CaseOutcome[] = [];

  for (const c of cases) {
    try {
      const loopResult = await runWithOptionalTimeout(c.run, c.timeoutMs);
      const verify = c.verify(loopResult);
      const toolErrors = loopResult.trace
        .flatMap((i) => i.toolEvents)
        .filter((e) => e.isError).length;
      const withinBudget = loopResult.iterations <= c.maxAllowedIterations;
      const passed = verify.passed && withinBudget;
      const reason = !verify.passed
        ? verify.reason
        : !withinBudget
        ? `Exceeded iteration budget (${loopResult.iterations} > ${c.maxAllowedIterations})`
        : verify.reason;

      outcomes.push({
        id: c.id,
        verified: verify.passed,
        withinBudget,
        passed,
        iterations: loopResult.iterations,
        toolErrors,
        stoppedBy: loopResult.stoppedBy,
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
