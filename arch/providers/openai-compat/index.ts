import { buildOpenAiCompatPiModel } from "../../generic/defaults.js";
import type { ProviderArch, SupplyDeclaration } from "../../generic/types.js";
import { checkOpenAiCompatBugs } from "./bugs.js";
import {
  detectOpenAiCompatEndpoint,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENAI_DEFAULT_BASE_URL,
} from "./detect.js";
import { createOpenAiCompatibleProvider } from "./provider.js";

export {
  detectOpenAiCompatEndpoint,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENAI_DEFAULT_BASE_URL,
} from "./detect.js";
export { checkOpenAiCompatBugs } from "./bugs.js";
export { createOpenAiCompatibleProvider } from "./provider.js";

const OPENAI_COMPAT_DEFAULT_SUPPLIES: readonly SupplyDeclaration[] = [
  {
    canonicalModelId: "openai/gpt-4o-mini",
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    wireModelId: "gpt-4o-mini",
    priority: 10,
  },
  {
    canonicalModelId: "deepseek/deepseek-chat",
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    wireModelId: "deepseek-chat",
    priority: 10,
  },
  {
    canonicalModelId: "deepseek/deepseek-reasoner",
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    wireModelId: "deepseek-reasoner",
    priority: 10,
  },
  {
    canonicalModelId: "qwen/qwen-plus",
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    wireModelId: "qwen-plus",
    priority: 10,
  },
  {
    canonicalModelId: "meta/llama-3.2",
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    wireModelId: "llama3.2",
    priority: 10,
  },
];

export const openaiCompatProviderArch: ProviderArch = {
  id: OPENAI_COMPAT_PROVIDER_ID,
  name: "OpenAI Compatible",
  protocol: "openai-completions",
  priority: 10,
  quirks: {
    supportsMidSystemMessage: false,
    allowKeylessLocal: true,
  },
  supportsWildcard: true,
  supplies: OPENAI_COMPAT_DEFAULT_SUPPLIES,
  detect: detectOpenAiCompatEndpoint,
  createNativeProvider: createOpenAiCompatibleProvider,
  buildPiModel: (spec, supply, endpoint) =>
    buildOpenAiCompatPiModel(
      spec,
      supply.wireModelId,
      OPENAI_COMPAT_PROVIDER_ID,
      endpoint?.baseUrl ?? OPENAI_DEFAULT_BASE_URL,
      supply.overrides
    ),
  checkBugs: checkOpenAiCompatBugs,
};
