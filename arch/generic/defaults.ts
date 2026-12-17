import type { Model } from "@earendil-works/pi-ai";
import type {
  ModelCapabilities,
  ModelCost,
  ModelQuirks,
  ModelSpec,
  SupplyOverrides,
} from "./types.js";

export const DEFAULT_MODEL_COST: ModelCost = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

export const DEFAULT_MODEL_CAPABILITIES: ModelCapabilities = {
  contextWindow: 128_000,
  maxTokens: 4096,
  input: ["text"],
  reasoning: false,
  supportsTools: true,
  supportsParallelTools: true,
};

export const DEFAULT_MODEL_QUIRKS: ModelQuirks = {
  supportsMidSystemMessage: false,
};

export function createGenericModelSpec(id: string): ModelSpec {
  const family = id.includes("/") ? id.split("/")[0]! : "generic";
  return {
    canonicalId: id,
    displayName: id,
    family,
    aliases: [],
    capabilities: {
      ...DEFAULT_MODEL_CAPABILITIES,
      input: [...DEFAULT_MODEL_CAPABILITIES.input],
    },
    defaultCost: { ...DEFAULT_MODEL_COST },
    quirks: { ...DEFAULT_MODEL_QUIRKS },
  };
}

/**
 * Generic fallback Pi Model builder for openai-completions providers
 * (analogous to include/asm-generic/ fallback helpers).
 */
export function buildOpenAiCompatPiModel(
  spec: ModelSpec,
  wireModelId: string,
  providerId: string,
  baseUrl: string,
  overrides?: SupplyOverrides
): Model<"openai-completions"> {
  const contextWindow =
    overrides?.contextWindow !== undefined
      ? Math.min(spec.capabilities.contextWindow, overrides.contextWindow)
      : spec.capabilities.contextWindow;
  const maxTokens =
    overrides?.maxTokens !== undefined
      ? Math.min(spec.capabilities.maxTokens, overrides.maxTokens)
      : spec.capabilities.maxTokens;
  const cost = overrides?.cost ?? spec.defaultCost;

  return {
    id: wireModelId,
    name: wireModelId,
    api: "openai-completions",
    provider: providerId,
    baseUrl: overrides?.baseUrl ?? baseUrl,
    reasoning: spec.capabilities.reasoning,
    input: [...spec.capabilities.input],
    cost: { ...cost },
    contextWindow,
    maxTokens,
  };
}
