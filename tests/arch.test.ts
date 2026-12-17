import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkOpenAiCompatBugs,
  createUmProviderArch,
  detectOpenAiCompatEndpoint,
  detectOpenRouterEndpoint,
  isLocalEndpoint,
  ModelRegistry,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENROUTER_BASE_URL,
  parseModelRef,
} from "../arch/index.js";
import { isKernelError } from "../lib/index.js";

describe("arch/: Static Model Specs, Provider Detection, Bugs & UM Virtual CPU", () => {
  it("ModelRegistry resolves canonical IDs, aliases, and synthesizes generic fallback specs", () => {
    const reg = new ModelRegistry();

    const byAlias = reg.resolve("deepseek-chat");
    assert.equal(byAlias.canonicalId, "deepseek/deepseek-chat");
    assert.equal(byAlias.family, "deepseek");
    assert.equal(byAlias.capabilities.contextWindow, 128_000);

    const byCanonical = reg.resolve("anthropic/claude-haiku-4-5");
    assert.equal(byCanonical.capabilities.contextWindow, 200_000);

    const custom = reg.resolve("qwen2.5-coder:14b");
    assert.equal(custom.canonicalId, "qwen2.5-coder:14b");
    assert.equal(custom.family, "generic");
  });

  it("parseModelRef only splits provider:model when prefix is a known provider ID", () => {
    const known = new Set(["openrouter", "openai-compatible"]);

    const pinned = parseModelRef("openrouter:openai/gpt-4o-mini", known);
    assert.equal(pinned.explicitProvider, "openrouter");
    assert.equal(pinned.modelId, "openai/gpt-4o-mini");

    // Preserve model tags containing ':' when prefix is NOT a registered provider
    const freeSlug = parseModelRef("arcee-ai/trinity-large-preview:free", known);
    assert.equal(freeSlug.explicitProvider, undefined);
    assert.equal(freeSlug.modelId, "arcee-ai/trinity-large-preview:free");

    const ollamaTag = parseModelRef("llama3.2:latest", known);
    assert.equal(ollamaTag.explicitProvider, undefined);
    assert.equal(ollamaTag.modelId, "llama3.2:latest");
  });

  it("openai-compat detect & checkBugs enforce AUD-024 fail-fast, local-no-key, and slug warnings", () => {
    assert.equal(isLocalEndpoint("http://localhost:11434/v1"), true);
    assert.equal(isLocalEndpoint("http://127.0.0.1:8000/v1"), true);
    assert.equal(isLocalEndpoint("https://api.deepseek.com/v1"), false);

    const local = detectOpenAiCompatEndpoint({
      OPENAI_BASE_URL: "http://localhost:11434/v1",
    });
    assert.ok(local);
    assert.equal(local.providerId, OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(local.apiKey, "local-no-key");
    assert.equal(local.isLocal, true);
    assert.equal(local.label, "local-openai-compatible");

    assert.throws(
      () =>
        detectOpenAiCompatEndpoint({
          OPENAI_BASE_URL: "https://api.deepseek.com/v1",
        }),
      (err) => isKernelError(err, "EINVAL")
    );

    const bugDiags = checkOpenAiCompatBugs({
      env: {
        OPENAI_BASE_URL: "https://api.deepseek.com/v1",
        OPENAI_API_KEY: "sk-ds",
      },
      endpoint: {
        providerId: OPENAI_COMPAT_PROVIDER_ID,
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-ds",
        label: "openai-compatible",
        isLocal: false,
      },
      wireModelId: "openai/gpt-4o-mini",
      isExplicitSupply: false,
    });
    assert.equal(bugDiags.length, 1);
    assert.equal(bugDiags[0]!.level, "warn");
    assert.equal(bugDiags[0]!.code, "ARCH_OPENROUTER_SLUG_ON_OPENAI_COMPAT");
  });

  it("openrouter detect & arch/um virtual provider behave deterministically", () => {
    assert.equal(detectOpenRouterEndpoint({}), null);
    const or = detectOpenRouterEndpoint({ OPENROUTER_API_KEY: "sk-or" });
    assert.ok(or);
    assert.equal(or.baseUrl, OPENROUTER_BASE_URL);
    assert.equal(or.isLocal, false);

    const um = createUmProviderArch({ providerId: "um-test-cpu" });
    assert.equal(um.arch.id, "um-test-cpu");
    assert.equal(um.arch.alwaysActive, true);
    assert.equal(um.arch.detect({})?.isLocal, true);
  });
});
