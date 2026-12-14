import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import {
  createModelRuntime,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENROUTER_BASE_URL,
  resolveEndpointConfig,
  resolveModel,
} from "../agent/2-model.js";
import { dataset } from "../eval/1-dataset.js";
import { callModel, createEvalModels, resolveEvalModel } from "../eval/2-model.js";
import { scoreContains, scoreExactMatch, scoreKeywords } from "../eval/3-scorers.js";
import { runEval } from "../eval/4-runner.js";

describe("Lesson 01: Pi AI 统一模型接口与 Eval Harness", () => {
  it("1.1 使用 fauxProvider() + completeSimple() 完成确定性离线调用", async () => {
    const models = createModels();
    const faux = fauxProvider({ provider: "lesson-01-basic" });
    models.setProvider(faux.provider);
    faux.setResponses([
      fauxAssistantMessage("Harness 是模型权重之外的一切工程底座。"),
    ]);

    const res = await models.completeSimple(faux.getModel(), {
      systemPrompt: "请用一句话简短回答。",
      messages: [{ role: "user", content: "什么是 AI Harness？", timestamp: Date.now() }],
    });

    assert.equal(res.stopReason, "stop");
    assert.equal(contentText(res.content), "Harness 是模型权重之外的一切工程底座。");
    assert.equal(faux.state.callCount, 1);
  });

  it("1.2 多端点配置解析与 Provider/Auth 真实注册（含 AUD-024 & AUD-025 回归）", async () => {
    const ollamaEnv = { OPENAI_BASE_URL: "http://localhost:11434/v1" };
    const ollama = resolveEndpointConfig(ollamaEnv);
    assert.equal(ollama.baseUrl, "http://localhost:11434/v1");
    assert.equal(ollama.apiKey, "local-no-key");
    assert.equal(ollama.providerLabel, "local-openai-compatible");

    const deepseekEnv = {
      OPENAI_BASE_URL: "https://api.deepseek.com/v1",
      OPENAI_API_KEY: "sk-ds",
    };
    const deepseek = resolveEndpointConfig(deepseekEnv);
    assert.equal(deepseek.baseUrl, "https://api.deepseek.com/v1");
    assert.equal(deepseek.apiKey, "sk-ds");

    // AUD-024: 远端 OPENAI_BASE_URL 缺 OPENAI_API_KEY 必须立刻 fail-fast
    assert.throws(() =>
      resolveEndpointConfig({ OPENAI_BASE_URL: "https://api.deepseek.com/v1" })
    );

    const openrouter = resolveEndpointConfig({ OPENROUTER_API_KEY: "sk-or" });
    assert.equal(openrouter.baseUrl, OPENROUTER_BASE_URL);
    assert.equal(openrouter.providerLabel, "openrouter");
    assert.throws(() => resolveEndpointConfig({}));

    // AUD-025: createEvalModels 与 createModelRuntime 真正注册了 openai-compatible 并解析出 apiKey
    const evalModelsOllama = createEvalModels(ollamaEnv);
    assert.ok(evalModelsOllama.getProvider(OPENAI_COMPAT_PROVIDER_ID));
    const ollamaAuth = await evalModelsOllama.getAuth(OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(ollamaAuth?.auth.apiKey, "local-no-key");
    assert.equal(ollamaAuth?.auth.baseUrl, "http://localhost:11434/v1");
    const evalModel = resolveEvalModel("llama3.2", evalModelsOllama, ollamaEnv);
    assert.equal(evalModel.provider, OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(evalModel.api, "openai-completions");

    const runtime = await createModelRuntime(deepseekEnv);
    assert.ok(runtime.getProvider(OPENAI_COMPAT_PROVIDER_ID));
    const dsModel = resolveModel("deepseek-chat", runtime, deepseekEnv);
    assert.equal(dsModel.provider, OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(dsModel.baseUrl, "https://api.deepseek.com/v1");
  });

  it("1.3 Eval Harness 实战：幻觉陷阱检测、边界匹配与空集防 NaN（含 AUD-029 回归）", async () => {
    const models = createModels();
    const faux = fauxProvider({ provider: "lesson-01-eval" });
    models.setProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage("Canberra"),
      fauxAssistantMessage("Rio de Janeiro"), // 踩中巴西首都幻觉陷阱
      fauxAssistantMessage("Canada"),
      fauxAssistantMessage("Three"),          // 英文数字词归一化为 "3"
      fauxAssistantMessage("8"),
      fauxAssistantMessage("2"),
      fauxAssistantMessage("India"),
      fauxAssistantMessage("raise"),
      fauxAssistantMessage("  42  "),
    ]);

    const run = await runEval(dataset, faux.getModel(), scoreContains, models);
    assert.equal(run.total, 8);
    assert.equal(run.passed, 7);
    assert.equal(run.results.filter((r) => r.fellForTrap).length, 1);
    assert.equal(scoreExactMatch("  Three ", "3"), 1);
    assert.equal(scoreExactMatch("twenty", "20"), 1);
    assert.equal(scoreKeywords("Pi SDK Harness", ["pi", "python"]), 0.5);

    // AUD-029 边界匹配与归一化陷阱检测回归
    assert.equal(scoreContains("12", "2"), 0);
    assert.equal(scoreContains("13", "3"), 0);
    assert.equal(scoreContains("An octopus has 3 hearts.", "3"), 1);

    const trapFaux = fauxProvider({ provider: "lesson-01-trap" });
    models.setProvider(trapFaux.provider);
    trapFaux.setResponses([
      fauxAssistantMessage("one"),
      fauxAssistantMessage("13"),
    ]);
    const boundaryRun = await runEval(
      [
        { id: "t1", input: "q", expected: "3", trap: "1", tags: ["bio"] },
        { id: "t2", input: "q", expected: "3", trap: "1", tags: ["bio"] },
      ],
      trapFaux.getModel(),
      scoreContains,
      models
    );
    assert.equal(boundaryRun.results[0]!.fellForTrap, true);
    assert.equal(boundaryRun.results[1]!.passed, false);
    assert.equal(boundaryRun.results[1]!.fellForTrap, false);

    // 空数据集不能除零产生 NaN
    const emptyRun = await runEval([], trapFaux.getModel(), scoreContains, models);
    assert.equal(emptyRun.avgScore, 0);
    assert.equal(emptyRun.avgLatencyMs, 0);

    const single = await callModel(faux.getModel(), "6 * 7 = ?", models);
    assert.equal(single, "42");
  });
});
