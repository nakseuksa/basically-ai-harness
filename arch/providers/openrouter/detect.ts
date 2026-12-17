import type { EnvMap, ProviderEndpoint } from "../../generic/types.js";

export const OPENROUTER_PROVIDER_ID = "openrouter";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export function detectOpenRouterEndpoint(env: EnvMap): ProviderEndpoint | null {
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }
  return {
    providerId: OPENROUTER_PROVIDER_ID,
    baseUrl: OPENROUTER_BASE_URL,
    apiKey,
    label: "openrouter",
    isLocal: false,
  };
}
