import { createProvider, type Provider } from "@earendil-works/pi-ai";
import {
  stream as openAiCompletionsStream,
  streamSimple as openAiCompletionsStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import type { EnvMap } from "../../generic/types.js";
import {
  detectOpenAiCompatEndpoint,
  OPENAI_COMPAT_PROVIDER_ID,
} from "./detect.js";

/**
 * AUD-025: Register a generic openai-completions Pi Provider wired to the
 * detected baseUrl + apiKey (including local Ollama "local-no-key").
 */
export function createOpenAiCompatibleProvider(
  env: EnvMap = process.env
): Provider<"openai-completions"> {
  return createProvider<"openai-completions">({
    id: OPENAI_COMPAT_PROVIDER_ID,
    name: "OpenAI Compatible",
    auth: {
      apiKey: {
        name: "OpenAI-compatible API key",
        resolve: async ({ credential }) => {
          if (credential?.key) {
            return { auth: { apiKey: credential.key }, source: "credential-store" };
          }
          try {
            const endpoint = detectOpenAiCompatEndpoint(env);
            if (endpoint) {
              return {
                auth: { apiKey: endpoint.apiKey, baseUrl: endpoint.baseUrl },
                source: endpoint.label,
              };
            }
          } catch {
            return undefined;
          }
          return undefined;
        },
      },
    },
    models: [],
    api: {
      stream: openAiCompletionsStream,
      streamSimple: openAiCompletionsStreamSimple,
    },
  });
}
