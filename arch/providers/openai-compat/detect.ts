import { KernelError } from "../../../lib/errno.js";
import { isLocalEndpoint } from "../../generic/endpoint.js";
import type { EnvMap, ProviderEndpoint } from "../../generic/types.js";

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const OPENAI_COMPAT_PROVIDER_ID = "openai-compatible";

/**
 * Detect OpenAI-compatible endpoint from environment variables.
 * AUD-024: only localhost / 127.0.0.1 / ::1 may omit OPENAI_API_KEY;
 * remote custom base URLs without a key fail fast immediately.
 */
export function detectOpenAiCompatEndpoint(env: EnvMap): ProviderEndpoint | null {
  const openAiBaseUrl = env.OPENAI_BASE_URL?.trim();
  const openAiApiKey = env.OPENAI_API_KEY?.trim();

  if (!openAiBaseUrl && !openAiApiKey) {
    return null;
  }

  const baseUrl = openAiBaseUrl || OPENAI_DEFAULT_BASE_URL;
  const local = isLocalEndpoint(baseUrl);
  if (!openAiApiKey && !local) {
    throw new KernelError(
      "EINVAL",
      `已配置远端 OPENAI_BASE_URL (${baseUrl})，但未设置 OPENAI_API_KEY。仅 localhost / 127.0.0.1 本地端点允许省略密钥。`
    );
  }

  return {
    providerId: OPENAI_COMPAT_PROVIDER_ID,
    baseUrl,
    apiKey: openAiApiKey || "local-no-key",
    label: local ? "local-openai-compatible" : "openai-compatible",
    isLocal: local,
  };
}
