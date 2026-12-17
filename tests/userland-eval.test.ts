import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import { executeTask } from "../kernel/index.js";
import { setupTopology } from "../topology/index.js";
import {
  dataset,
  evaluateAgentSuite,
  runModelEval,
  scoreContains,
  scoreExactMatch,
  scoreKeywords,
} from "../userland/eval/index.js";
import { createWeatherLookupTool } from "../userland/showcase/index.js";

describe("userland/eval: Model Hallucination Eval & Agent Trajectory Regression Suite", () => {
  it("runModelEval detects hallucination traps with AUD-029 boundary scoring and zero-case NaN protection", async () => {
    const um = createUmProviderArch({ providerId: "um-eval-model" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    um.faux.setResponses([
      fauxAssistantMessage("Canberra"),
      fauxAssistantMessage("Rio de Janeiro"), // trap hit
      fauxAssistantMessage("Canada"),
      fauxAssistantMessage("Three"), // normalized to 3
      fauxAssistantMessage("8"),
      fauxAssistantMessage("2"),
      fauxAssistantMessage("India"),
      fauxAssistantMessage("raise"),
    ]);

    const run = await runModelEval(dataset, um.getModel(), scoreContains, runtime);
    assert.equal(run.total, 8);
    assert.equal(run.passed, 7);
    assert.equal(run.results.filter((r) => r.fellForTrap).length, 1);

    assert.equal(scoreExactMatch("  Three ", "3"), 1);
    assert.equal(scoreKeywords("Linux Kernel Harness", ["linux", "python"]), 0.5);

    const empty = await runModelEval([], um.getModel(), scoreContains, runtime);
    assert.equal(empty.avgScore, 0);
    assert.equal(empty.avgLatencyMs, 0);
  });

  it("evaluateAgentSuite tracks pass rate, guardrail trips, and isolates single-case exceptions/timeouts (AUD-034)", async () => {
    const f1 = createUmProviderArch({ providerId: "um-suite-1" });
    const f2 = createUmProviderArch({ providerId: "um-suite-2" });
    const f3 = createUmProviderArch({ providerId: "um-suite-3" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [f1.arch, f2.arch, f3.arch],
    });
    const tools = [createWeatherLookupTool()];

    f1.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
      ]),
      fauxAssistantMessage("Tokyo is 22.0°C."),
    ]);
    f2.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
      ]),
      fauxAssistantMessage([
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
      ]),
      fauxAssistantMessage([
        fauxToolCall("get_weather", { city: "Tokyo", unit: "CELSIUS" }),
      ]),
    ]);
    f3.faux.setResponses([fauxAssistantMessage("ALL_GOOD")]);

    const report = await evaluateAgentSuite([
      {
        id: "weather-happy",
        description: "Happy path",
        run: () =>
          executeTask({
            runtime,
            model: f1.getModel(),
            prompt: "Tokyo weather?",
            tools,
          }),
        verify: (res) =>
          res.answer.includes("22.0")
            ? { passed: true, reason: "Accurate" }
            : { passed: false, reason: "Wrong" },
        maxAllowedIterations: 3,
      },
      {
        id: "weather-loop-guardrail",
        description: "Guardrail trip",
        run: () =>
          executeTask({
            runtime,
            model: f2.getModel(),
            prompt: "Loop forever",
            tools,
            taskOptions: { limits: { maxIterations: 2 } },
          }),
        verify: (res) =>
          res.stoppedBy === "model"
            ? { passed: true, reason: "Completed" }
            : { passed: false, reason: `Aborted by ${res.stoppedBy}` },
        maxAllowedIterations: 3,
      },
      {
        id: "case-throws",
        description: "Throws exception",
        run: async () => {
          throw new Error("Simulated upstream crash");
        },
        verify: () => ({ passed: true, reason: "n/a" }),
        maxAllowedIterations: 3,
      },
      {
        id: "case-after-crash",
        description: "Must still run after crash",
        run: () =>
          executeTask({
            runtime,
            model: f3.getModel(),
            prompt: "ping",
            tools: [],
          }),
        verify: (res) =>
          res.answer.includes("ALL_GOOD")
            ? { passed: true, reason: "OK" }
            : { passed: false, reason: "Bad" },
        maxAllowedIterations: 3,
      },
    ]);

    assert.equal(report.total, 4);
    assert.equal(report.passedCount, 2);
    assert.equal(report.guardrailTrips, 1);
    assert.equal(report.outcomes[2]!.stoppedBy, "error");
    assert.equal(report.outcomes[3]!.passed, true);
  });
});
