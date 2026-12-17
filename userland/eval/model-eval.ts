import "dotenv/config";
import { pathToFileURL } from "node:url";
import type { ModelRef } from "../../arch/index.js";
import { containsToken } from "../../lib/index.js";
import { setupTopology, type ComputeRuntime } from "../../topology/index.js";
import { dataset, type TestCase } from "./dataset.js";
import { scoreContains, type ScorerFn } from "./scorers.js";

export interface ModelEvalCaseResult {
  readonly id: string;
  readonly expected: string;
  readonly actual: string;
  readonly trap: string | undefined;
  readonly fellForTrap: boolean;
  readonly score: number;
  readonly passed: boolean;
  readonly latencyMs: number;
}

export interface ModelEvalRun {
  readonly model: string;
  readonly results: readonly ModelEvalCaseResult[];
  readonly passed: number;
  readonly total: number;
  readonly avgScore: number;
  readonly avgLatencyMs: number;
}

export async function callEvalModel(
  model: ModelRef,
  prompt: string,
  runtime: ComputeRuntime
): Promise<string> {
  const res = await runtime.completeSimple(
    model,
    {
      systemPrompt:
        "Answer as briefly as possible. One word or number if you can. No punctuation.",
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    },
    { maxTokens: 64 }
  );
  return res.text;
}

export async function runModelEval(
  cases: readonly TestCase[],
  model: ModelRef,
  scorer: ScorerFn,
  runtime?: ComputeRuntime
): Promise<ModelEvalRun> {
  const activeRuntime = runtime ?? (await setupTopology());
  const resolved = activeRuntime.resolve(model);
  const modelName = `${resolved.providerId}/${resolved.wireModelId}`;
  const results: ModelEvalCaseResult[] = [];

  for (const testCase of cases) {
    const start = Date.now();
    const actual = await callEvalModel(model, testCase.input, activeRuntime);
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
  const avgScore =
    total === 0 ? 0 : results.reduce((sum, r) => sum + r.score, 0) / total;
  const avgLatencyMs =
    total === 0 ? 0 : results.reduce((sum, r) => sum + r.latencyMs, 0) / total;

  return { model: modelName, results, passed, total, avgScore, avgLatencyMs };
}

function printRun(run: ModelEvalRun): void {
  console.log(`\n=== ${run.model} ===\n`);
  console.table(
    run.results.map((r) => ({
      id: r.id,
      passed: r.passed ? "✓" : "✗",
      fellForTrap: r.fellForTrap ? "🪤" : "",
      expected: r.expected,
      actual: r.actual,
      latencyMs: r.latencyMs,
    }))
  );
}

function printComparison(runs: readonly ModelEvalRun[]): void {
  console.log("\n=== COMPARISON ===\n");
  console.table(
    runs.map((run) => ({
      model: run.model,
      passed: `${run.passed} / ${run.total}`,
      traps: run.results.filter((r) => r.fellForTrap).length,
      avgScore: run.avgScore.toFixed(2),
      avgLatencyMs: run.avgLatencyMs.toFixed(0),
    }))
  );
}

const DEFAULT_CLI_MODELS = [
  "ibm-granite/granite-4.0-h-micro",
  "anthropic/claude-haiku-4-5",
  "arcee-ai/trinity-large-preview:free",
];

async function runCli(): Promise<void> {
  const runtime = await setupTopology();
  const runs = await Promise.all(
    DEFAULT_CLI_MODELS.map((m) => runModelEval(dataset, m, scoreContains, runtime))
  );
  for (const run of runs) printRun(run);
  printComparison(runs);
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  runCli().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
