export * from "./generic/types.js";
export { isLocalEndpoint, parseModelRef } from "./generic/endpoint.js";
export {
  buildOpenAiCompatPiModel,
  clonePiModelWithOverrides,
  createGenericModelSpec,
  createModelSpecFromPiModel,
  DEFAULT_MODEL_CAPABILITIES,
  DEFAULT_MODEL_COST,
  DEFAULT_MODEL_QUIRKS,
} from "./generic/defaults.js";
export { BUILTIN_MODEL_SPECS } from "./models/catalog.js";
export { ModelRegistry } from "./models/registry.js";
export {
  checkOpenAiCompatBugs,
  createOpenAiCompatibleProvider,
  detectOpenAiCompatEndpoint,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENAI_DEFAULT_BASE_URL,
  openaiCompatProviderArch,
} from "./providers/openai-compat/index.js";
export {
  createOpenRouterProvider,
  detectOpenRouterEndpoint,
  OPENROUTER_BASE_URL,
  OPENROUTER_PROVIDER_ID,
  openrouterProviderArch,
} from "./providers/openrouter/index.js";
export {
  createUmProviderArch,
  type FauxProviderInstance,
  type UmProviderHandle,
  type UmProviderOptions,
} from "./providers/um/index.js";
