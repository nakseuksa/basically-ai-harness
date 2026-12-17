import type {
  ModelSpec,
  ProviderArch,
  SupplyOverrides,
} from "../arch/index.js";
import type { EffectiveCapabilities, EffectiveQuirks } from "./types.js";

/**
 * Reconcile model-intrinsic capabilities with provider-level overrides.
 * Hard ceilings (contextWindow, maxTokens) take the minimum of model and provider caps;
 * pricing prefers provider-specific overrides.
 */
export function mergeCapabilities(
  model: ModelSpec,
  overrides?: SupplyOverrides
): EffectiveCapabilities {
  const contextWindow =
    overrides?.contextWindow !== undefined
      ? Math.min(model.capabilities.contextWindow, overrides.contextWindow)
      : model.capabilities.contextWindow;

  const maxTokens =
    overrides?.maxTokens !== undefined
      ? Math.min(model.capabilities.maxTokens, overrides.maxTokens)
      : model.capabilities.maxTokens;

  return {
    contextWindow,
    maxTokens,
    input: [...model.capabilities.input],
    reasoning: model.capabilities.reasoning,
    supportsTools: model.capabilities.supportsTools,
    supportsParallelTools: model.capabilities.supportsParallelTools,
    cost: { ...(overrides?.cost ?? model.defaultCost) },
  };
}

/**
 * Merge model quirks and provider quirks by intersection of capabilities
 * (if either the model or provider lacks a capability, the effective pair lacks it).
 */
export function mergeQuirks(
  model: ModelSpec,
  provider: ProviderArch
): EffectiveQuirks {
  return {
    supportsMidSystemMessage:
      model.quirks.supportsMidSystemMessage &&
      provider.quirks.supportsMidSystemMessage,
    allowKeylessLocal: provider.quirks.allowKeylessLocal,
  };
}
