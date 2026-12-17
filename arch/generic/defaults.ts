import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ModelCapabilities,
  ModelCost,
  ModelInputModality,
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
 * Construct a ModelSpec directly from a native Pi catalog Model so unregistered
 * catalog models retain their real contextWindow, maxTokens, reasoning, and cost.
 */
export function createModelSpecFromPiModel(
  canonicalId: string,
  model: Model<Api>
): ModelSpec {
  const family = canonicalId.includes("/") ? canonicalId.split("/")[0]! : "generic";
  const input: ModelInputModality[] = model.input.filter(
    (m): m is ModelInputModality => m === "text" || m === "image"
  );
  return {
    canonicalId,
    displayName: model.name || canonicalId,
    family,
    aliases: [],
    capabilities: {
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      input: input.length > 0 ? input : ["text"],
      reasoning: Boolean(model.reasoning),
      supportsTools: true,
      supportsParallelTools: true,
    },
    defaultCost: { ...model.cost },
    quirks: { ...DEFAULT_MODEL_QUIRKS },
  };
}

/**
 * Clone a Pi catalog Model and apply monotonic capability ceilings and supply overrides.
 * Never returns the shared catalog reference directly.
 */
export function clonePiModelWithOverrides(
  baseModel: Model<Api>,
  spec: ModelSpec,
  overrides?: SupplyOverrides
): Model<Api> {
  const contextWindow = Math.min(
    baseModel.contextWindow,
    spec.capabilities.contextWindow,
    overrides?.contextWindow ?? Number.POSITIVE_INFINITY
  );
  const maxTokens = Math.min(
    baseModel.maxTokens,
    spec.capabilities.maxTokens,
    overrides?.maxTokens ?? Number.POSITIVE_INFINITY
  );
  return {
    ...baseModel,
    baseUrl: overrides?.baseUrl ?? baseModel.baseUrl,
    input: [...baseModel.input],
    cost: { ...(overrides?.cost ?? baseModel.cost) },
    contextWindow,
    maxTokens,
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
