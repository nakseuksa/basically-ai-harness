import {
  buildOpenAiCompatPiModel,
  clonePiModelWithOverrides,
} from "../../generic/defaults.js";
import type { ProviderArch, SupplyDeclaration } from "../../generic/types.js";
import {
  detectOpenRouterEndpoint,
  OPENROUTER_BASE_URL,
  OPENROUTER_PROVIDER_ID,
} from "./detect.js";
import { createOpenRouterProvider } from "./provider.js";

export {
  detectOpenRouterEndpoint,
  OPENROUTER_BASE_URL,
  OPENROUTER_PROVIDER_ID,
} from "./detect.js";
export { createOpenRouterProvider } from "./provider.js";

const OPENROUTER_DEFAULT_SUPPLIES: readonly SupplyDeclaration[] = [
  {
    canonicalModelId: "openai/gpt-4o-mini",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "openai/gpt-4o-mini",
    priority: 20,
  },
  {
    canonicalModelId: "anthropic/claude-haiku-4-5",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "anthropic/claude-haiku-4-5",
    priority: 20,
  },
  {
    canonicalModelId: "deepseek/deepseek-chat",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "deepseek/deepseek-chat",
    priority: 20,
  },
  {
    canonicalModelId: "deepseek/deepseek-reasoner",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "deepseek/deepseek-reasoner",
    priority: 20,
  },
  {
    canonicalModelId: "qwen/qwen-plus",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "qwen/qwen-plus",
    priority: 20,
  },
  {
    canonicalModelId: "meta/llama-3.2",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "meta-llama/llama-3.2-3b-instruct",
    priority: 20,
  },
  {
    canonicalModelId: "ibm-granite/granite-4.0-h-micro",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "ibm-granite/granite-4.0-h-micro",
    priority: 20,
  },
  {
    canonicalModelId: "arcee-ai/trinity-large-preview:free",
    providerId: OPENROUTER_PROVIDER_ID,
    wireModelId: "arcee-ai/trinity-large-preview:free",
    priority: 20,
  },
];

export const openrouterProviderArch: ProviderArch = {
  id: OPENROUTER_PROVIDER_ID,
  name: "OpenRouter",
  protocol: "openai-completions",
  priority: 20,
  quirks: {
    supportsMidSystemMessage: false,
    allowKeylessLocal: false,
  },
  supportsWildcard: true,
  supplies: OPENROUTER_DEFAULT_SUPPLIES,
  detect: detectOpenRouterEndpoint,
  createNativeProvider: () => createOpenRouterProvider(),
  lookupCatalogModel: (wireModelId, catalog) =>
    catalog.getModel(OPENROUTER_PROVIDER_ID, wireModelId),
  buildPiModel: (spec, supply, endpoint, catalog) => {
    const catalogHit = catalog.getModel(OPENROUTER_PROVIDER_ID, supply.wireModelId);
    if (catalogHit) {
      return clonePiModelWithOverrides(catalogHit, spec, supply.overrides);
    }
    return buildOpenAiCompatPiModel(
      spec,
      supply.wireModelId,
      OPENROUTER_PROVIDER_ID,
      endpoint?.baseUrl ?? OPENROUTER_BASE_URL,
      supply.overrides
    );
  },
};
