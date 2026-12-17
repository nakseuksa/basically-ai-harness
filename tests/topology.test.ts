import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
  createUmProviderArch,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENROUTER_BASE_URL,
} from "../arch/index.js";
import { AuditContext } from "../audit/index.js";
import { isKernelError } from "../lib/index.js";
import { setupTopology } from "../topology/index.js";

describe("topology/: M:N Model <-> Provider Supply Graph, Capabilities & Multi-Source Routing", () => {
  it("supports 1 Provider -> Many Models and 1 Model -> Many Providers with wireModelId & capability merging", async () => {
    const localUm = createUmProviderArch({
      providerId: "um-local",
      priority: 30,
      isLocal: true,
      supportsWildcard: false,
      supplies: [
        {
          canonicalModelId: "deepseek/deepseek-chat",
          providerId: "um-local",
          wireModelId: "deepseek-v3:local",
          priority: 30,
          overrides: {
            contextWindow: 32_000,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        },
        {
          canonicalModelId: "meta/llama-3.2",
          providerId: "um-local",
          wireModelId: "llama3.2:latest",
          priority: 5,
        },
      ],
    });

    const cloudCheap = createUmProviderArch({
      providerId: "um-cloud-cheap",
      priority: 20,
      isLocal: false,
      supportsWildcard: false,
      supplies: [
        {
          canonicalModelId: "deepseek/deepseek-chat",
          providerId: "um-cloud-cheap",
          wireModelId: "deepseek-ai/DeepSeek-V3",
          priority: 20,
          overrides: {
            contextWindow: 64_000,
            cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 },
          },
        },
      ],
    });

    const cloudFull = createUmProviderArch({
      providerId: "um-cloud-full",
      priority: 10,
      isLocal: false,
      supportsWildcard: false,
      supplies: [
        {
          canonicalModelId: "deepseek/deepseek-chat",
          providerId: "um-cloud-full",
          wireModelId: "deepseek/deepseek-chat",
          priority: 10,
          overrides: {
            cost: { input: 0.5, output: 1.5, cacheRead: 0, cacheWrite: 0 },
          },
        },
        {
          canonicalModelId: "openai/gpt-4o-mini",
          providerId: "um-cloud-full",
          wireModelId: "openai/gpt-4o-mini",
          priority: 10,
        },
      ],
    });

    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [localUm.arch, cloudCheap.arch, cloudFull.arch],
    });

    // 1 Provider -> Many Models
    assert.equal(runtime.supplies.getSuppliesForProvider("um-local").length, 2);
    assert.equal(runtime.supplies.getSuppliesForProvider("um-cloud-full").length, 2);

    // 1 Model -> Many Providers (alias "deepseek-chat" normalizes to "deepseek/deepseek-chat")
    const allCandidates = runtime.resolveCandidates("deepseek-chat");
    assert.equal(allCandidates.length, 3);
    assert.deepEqual(
      allCandidates.map((c) => c.providerId),
      ["um-cloud-full", "um-cloud-cheap", "um-local"]
    );

    // Capability intersection: model native 128k capped by provider override 64k / 32k
    assert.equal(allCandidates[0]!.capabilities.contextWindow, 128_000);
    assert.equal(allCandidates[1]!.capabilities.contextWindow, 64_000);
    assert.equal(allCandidates[2]!.capabilities.contextWindow, 32_000);

    // Routing policies: cost-first & local-first
    const cheapest = runtime.resolve("deepseek-chat", { policy: "cost-first" });
    assert.equal(cheapest.providerId, "um-local");
    assert.equal(cheapest.wireModelId, "deepseek-v3:local");

    const cheapestCloud = runtime.resolve("deepseek-chat", {
      policy: "cost-first",
      filter: { excludedProviders: ["um-local"] },
    });
    assert.equal(cheapestCloud.providerId, "um-cloud-cheap");
    assert.equal(cheapestCloud.wireModelId, "deepseek-ai/DeepSeek-V3");

    const localFirst = runtime.resolve("deepseek-chat", { policy: "local-first" });
    assert.equal(localFirst.providerId, "um-local");

    // Context window constraint filter skips capped providers
    const longCtx = runtime.resolve("deepseek-chat", {
      policy: "cost-first",
      filter: { minContextWindow: 100_000 },
    });
    assert.equal(longCtx.providerId, "um-cloud-full");

    // Explicit provider:model pinning & wire-id reverse lookup
    const pinned = runtime.resolve("um-cloud-cheap:deepseek-ai/DeepSeek-V3");
    assert.equal(pinned.providerId, "um-cloud-cheap");
    assert.equal(pinned.canonicalModelId, "deepseek/deepseek-chat");
    assert.equal(pinned.wireModelId, "deepseek-ai/DeepSeek-V3");

    // Offline execution via completeSimple + route audit recording
    cloudFull.faux.setResponses([fauxAssistantMessage("42")]);
    const audit = new AuditContext({ taskId: "topo-test" });
    const res = await runtime.completeSimple(
      "deepseek-chat",
      {
        systemPrompt: "Be concise.",
        messages: [{ role: "user", content: "6 * 7?", timestamp: Date.now() }],
      },
      { resolveOptions: { audit } }
    );
    assert.equal(res.text, "42");
    assert.equal(res.resolved.providerId, "um-cloud-full");
    assert.equal(audit.getRouteEvents().length, 1);
    assert.equal(audit.getRouteEvents()[0]!.canonicalModelId, "deepseek/deepseek-chat");
  });

  it("routes across builtin openai-compatible and openrouter with AUD-024 & AUD-025 invariants", async () => {
    const ollamaEnv = { OPENAI_BASE_URL: "http://localhost:11434/v1" };
    const ollamaRuntime = await setupTopology({ env: ollamaEnv });

    const ep = ollamaRuntime.resolveEndpoint();
    assert.equal(ep.providerId, OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(ep.apiKey, "local-no-key");
    assert.equal(ep.isLocal, true);

    const auth = await ollamaRuntime.piRuntime.getAuth(OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(auth?.auth.apiKey, "local-no-key");
    assert.equal(auth?.auth.baseUrl, "http://localhost:11434/v1");

    const resolved = ollamaRuntime.resolve("llama3.2");
    assert.equal(resolved.providerId, OPENAI_COMPAT_PROVIDER_ID);
    assert.equal(resolved.wireModelId, "llama3.2");
    assert.equal(resolved.piModel.api, "openai-completions");

    // Dual-configured env exposes BOTH openai-compatible and openrouter as candidates
    const dualRuntime = await setupTopology({
      env: {
        OPENAI_BASE_URL: "https://api.deepseek.com/v1",
        OPENAI_API_KEY: "sk-ds",
        OPENROUTER_API_KEY: "sk-or",
      },
    });
    const dualCandidates = dualRuntime.resolveCandidates("deepseek-chat");
    assert.deepEqual(
      dualCandidates.map((c) => [c.providerId, c.wireModelId]),
      [
        ["openai-compatible", "deepseek-chat"],
        ["openrouter", "deepseek/deepseek-chat"],
      ]
    );

    // AUD-024 remote endpoint missing key fails fast
    const badRuntime = await setupTopology({
      env: { OPENAI_BASE_URL: "https://api.deepseek.com/v1" },
    });
    assert.throws(
      () => badRuntime.resolveEndpoint(),
      (err) => isKernelError(err, "EINVAL")
    );

    // OpenRouter-only env resolves OpenRouter endpoint cleanly
    const orRuntime = await setupTopology({ env: { OPENROUTER_API_KEY: "sk-or" } });
    assert.equal(orRuntime.resolveEndpoint().baseUrl, OPENROUTER_BASE_URL);
  });

  it("enforces catalog overrides without shared-reference mutation, preserves catalog capabilities, and ranks unknown wildcard costs last (F-11)", async () => {
    const topo = await setupTopology({
      env: {
        OPENROUTER_API_KEY: "sk-or-test",
        OPENAI_API_KEY: "sk-openai-test",
      },
      supplies: [
        {
          canonicalModelId: "openai/gpt-4o-mini",
          providerId: "openrouter",
          wireModelId: "openai/gpt-4o-mini",
          priority: 1,
          overrides: { contextWindow: 8_000, maxTokens: 512 },
        },
      ],
    });

    // 1. OpenRouter catalog hit applies supply overrides on piModel and clones object
    const rawCatalogModel = topo.piRuntime.getModel("openrouter", "openai/gpt-4o-mini");
    const overridden = topo.resolve("openrouter:openai/gpt-4o-mini");
    assert.equal(overridden.capabilities.contextWindow, 8_000);
    assert.equal(overridden.capabilities.maxTokens, 512);
    assert.equal(overridden.piModel.contextWindow, 8_000);
    assert.equal(overridden.piModel.maxTokens, 512);
    if (rawCatalogModel) {
      assert.notEqual(overridden.piModel, rawCatalogModel);
      assert.notEqual(rawCatalogModel.maxTokens, 512);
    }

    // 2. Unregistered OpenRouter catalog model preserves real capabilities & beats unknown-cost wildcard under cost-first
    const orProvider = topo.piRuntime.getProvider("openrouter");
    const unregisteredReasoningModel = orProvider
      ?.getModels()
      .find(
        (m) =>
          !topo.models.find(m.id) &&
          m.reasoning === true &&
          m.contextWindow > 128_000 &&
          m.cost.input + m.cost.output > 0
      );
    assert.ok(
      unregisteredReasoningModel,
      "Expected at least one unregistered reasoning/high-context model in OpenRouter catalog"
    );

    const catalogOnly = topo.resolve(unregisteredReasoningModel.id, {
      filter: {
        requireReasoning: true,
        minContextWindow: unregisteredReasoningModel.contextWindow,
      },
    });
    assert.equal(catalogOnly.providerId, "openrouter");
    assert.equal(catalogOnly.source, "catalog");
    assert.equal(catalogOnly.capabilities.reasoning, true);
    assert.equal(
      catalogOnly.capabilities.contextWindow,
      unregisteredReasoningModel.contextWindow
    );
    assert.notEqual(catalogOnly.piModel, unregisteredReasoningModel);

    // cost-first must pick real catalog-priced openrouter route over unknown-cost openai-compatible wildcard
    const costWinner = topo.resolve(unregisteredReasoningModel.id, {
      policy: "cost-first",
    });
    assert.equal(costWinner.providerId, "openrouter");
    assert.equal(costWinner.source, "catalog");
    assert.equal(costWinner.costKnown, true);

    // 3. Passthrough respects um isLocal: false
    const remoteUm = createUmProviderArch({
      providerId: "um-remote-check",
      isLocal: false,
    });
    const umRuntime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [remoteUm.arch],
    });
    assert.equal(umRuntime.resolve(remoteUm.getModel()).isLocal, false);
  });
});
