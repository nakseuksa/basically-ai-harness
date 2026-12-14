import "dotenv/config";
import {
  createProvider,
  InMemoryCredentialStore,
  type Api,
  type Model,
  type Provider,
} from "@earendil-works/pi-ai";
import {
  stream as openAiCompletionsStream,
  streamSimple as openAiCompletionsStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENAI_COMPAT_PROVIDER_ID = "openai-compatible";

export type EndpointConfig = {
  baseUrl: string;
  apiKey: string;
  provider: typeof OPENAI_COMPAT_PROVIDER_ID | "openrouter";
  providerLabel: string;
};

function isLocalEndpoint(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * 纯函数解析环境变量中的模型端点配置：
 *  1. 优先 OPENAI_BASE_URL / OPENAI_API_KEY（支持 DeepSeek / 通义千问 / 硅基流动 / 本地 Ollama）
 *     - 仅 localhost / 127.0.0.1 允许省略密钥并填充 "local-no-key"；远端端点缺密钥立即 fail-fast（AUD-024）
 *  2. 否则回退到 OPENROUTER_API_KEY
 */
export function resolveEndpointConfig(
  env: Record<string, string | undefined> = process.env
): EndpointConfig {
  const openAiBaseUrl = env.OPENAI_BASE_URL?.trim();
  const openAiApiKey = env.OPENAI_API_KEY?.trim();

  if (openAiBaseUrl || openAiApiKey) {
    const baseUrl = openAiBaseUrl || OPENAI_DEFAULT_BASE_URL;
    const local = isLocalEndpoint(baseUrl);
    if (!openAiApiKey && !local) {
      throw new Error(
        `已配置远端 OPENAI_BASE_URL (${baseUrl})，但未设置 OPENAI_API_KEY。仅 localhost / 127.0.0.1 本地端点允许省略密钥。`
      );
    }
    const apiKey = openAiApiKey || "local-no-key";
    const providerLabel = local ? "local-openai-compatible" : "openai-compatible";
    return { baseUrl, apiKey, provider: OPENAI_COMPAT_PROVIDER_ID, providerLabel };
  }

  const openRouterKey = env.OPENROUTER_API_KEY?.trim();
  if (openRouterKey) {
    return {
      baseUrl: OPENROUTER_BASE_URL,
      apiKey: openRouterKey,
      provider: "openrouter",
      providerLabel: "openrouter",
    };
  }

  throw new Error(
    "未检测到可用模型密钥。请在 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY 或 OPENROUTER_API_KEY。"
  );
}

/**
 * AUD-025 修复：注册支持 `openai-completions` 协议的通用 OpenAI 兼容 Provider，
 * 将 resolveEndpointConfig 解析出的 baseUrl 与 apiKey（含本地 Ollama 的 "local-no-key"）
 * 真正接入 Pi AI 的 auth 与 streaming 管线。
 */
export function createOpenAiCompatibleProvider(
  env: Record<string, string | undefined> = process.env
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
            const cfg = resolveEndpointConfig(env);
            if (cfg.provider === OPENAI_COMPAT_PROVIDER_ID) {
              return {
                auth: { apiKey: cfg.apiKey, baseUrl: cfg.baseUrl },
                source: cfg.providerLabel,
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

export async function createModelRuntime(
  env: Record<string, string | undefined> = process.env
): Promise<ModelRuntime> {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider(createOpenAiCompatibleProvider(env));
  return runtime;
}

export function resolveModel(
  model: string | Model<Api>,
  runtime: ModelRuntime,
  env: Record<string, string | undefined> = process.env
): Model<Api> {
  if (typeof model !== "string") {
    return model;
  }

  const colonIdx = model.indexOf(":");
  if (colonIdx > 0) {
    const maybeProvider = model.slice(0, colonIdx);
    const maybeModelId = model.slice(colonIdx + 1);
    if (runtime.getProvider(maybeProvider)) {
      const found = runtime.getModel(maybeProvider, maybeModelId);
      if (found) return found;
    }
  }

  if (env.OPENAI_BASE_URL?.trim() || env.OPENAI_API_KEY?.trim()) {
    const endpoint = resolveEndpointConfig(env);
    console.error(
      `[ModelFactory] provider=${endpoint.providerLabel} baseUrl=${endpoint.baseUrl} model=${model}`
    );
    if (model.includes("/")) {
      console.error(
        `[ModelFactory] WARNING: model '${model}' looks like an OpenRouter slug (provider/model). Set MODEL explicitly for custom OPENAI_BASE_URL endpoints.`
      );
    }
    return {
      id: model,
      name: model,
      api: "openai-completions",
      provider: OPENAI_COMPAT_PROVIDER_ID,
      baseUrl: endpoint.baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 4096,
    };
  }

  const catalogModel = runtime.getModel("openrouter", model);
  if (catalogModel) {
    return catalogModel;
  }

  return {
    id: model,
    name: model,
    api: "openai-completions",
    provider: "openrouter",
    baseUrl: OPENROUTER_BASE_URL,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096,
  };
}
