// ─────────────────────────────────────────────
// PART 4: The runner
// ─────────────────────────────────────────────

import type { Api, Model, Models } from "@earendil-works/pi-ai";
import type { TestCase } from "./1-dataset.js";
import { containsToken, type ScorerFn } from "./3-scorers.js";
import { callModel, evalModels } from "./2-model.js";

export type RunResult = {
  id: string;
  expected: string;
  actual: string;
  trap: string | undefined;   // the wrong answer we expected it to give
  fellForTrap: boolean;       // true if it said the trap answer instead
  score: number;
  passed: boolean;
  latencyMs: number;
};

export type EvalRun = {
  model: string;
  results: RunResult[];
  passed: number;
  total: number;
  avgScore: number;
  avgLatencyMs: number;
};

export async function runEval(
  cases: TestCase[],
  model: string | Model<Api>,
  scorer: ScorerFn,
  models: Models = evalModels
): Promise<EvalRun> {
  const modelName = typeof model === "string" ? model : `${model.provider}/${model.id}`;
  const results: RunResult[] = [];

  for (const testCase of cases) {
    const start = Date.now();
    const actual = await callModel(model, testCase.input, models);
    const latencyMs = Date.now() - start;
    const score = scorer(actual, testCase.expected);

    const fellForTrap =
      testCase.trap !== undefined && containsToken(actual, testCase.trap);

    results.push({
      id: testCase.id,
      expected: testCase.expected,
      actual,
      trap: testCase.trap,
      fellForTrap,
      score,
      passed: score >= 1,
      latencyMs,
    });
  }

  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const avgScore = total === 0 ? 0 : results.reduce((sum, r) => sum + r.score, 0) / total;
  const avgLatencyMs = total === 0 ? 0 : results.reduce((sum, r) => sum + r.latencyMs, 0) / total;

  return { model: modelName, results, passed, total, avgScore, avgLatencyMs };
}
