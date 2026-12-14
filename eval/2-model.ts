import "dotenv/config";
import {
  contentText,
  createModels,
  type Api,
  type Model,
  type Models,
} from "@earendil-works/pi-ai";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import {
  createOpenAiCompatibleProvider,
  OPENAI_COMPAT_PROVIDER_ID,
  OPENROUTER_BASE_URL,
  resolveEndpointConfig,
} from "../agent/2-model.js";

/**
 * AUD-025 修复：同时注册 openrouter 与 openai-compatible 两个 Provider，
 * 让 DeepSeek / 通义千问 / 硅基流动 / 本地 Ollama 与 OpenRouter 在 Eval 中均可正常调用。
 */
export function createEvalModels(
  env: Record<string, string | undefined> = process.env
): Models {
  const models = createModels();
  models.setProvider(openrouterProvider());
  models.setProvider(createOpenAiCompatibleProvider(env));
  return models;
}

export const evalModels = createEvalModels();

export function resolveEvalModel(
  model: string | Model<Api>,
  models: Models = evalModels,
  env: Record<string, string | undefined> = process.env
): Model<Api> {
  if (typeof model !== "string") {
    return model;
  }

  if (env.OPENAI_BASE_URL?.trim() || env.OPENAI_API_KEY?.trim()) {
    const endpoint = resolveEndpointConfig(env);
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

  const catalogModel = models.getModel("openrouter", model);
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

export async function callModel(
  model: string | Model<Api>,
  prompt: string,
  models: Models = evalModels,
  env: Record<string, string | undefined> = process.env
): Promise<string> {
  const resolvedModel = resolveEvalModel(model, models, env);
  const response = await models.completeSimple(
    resolvedModel,
    {
      systemPrompt:
        "Answer as briefly as possible. One word or number if you can. No punctuation.",
      messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
    },
    { maxTokens: 64 }
  );

  if (response.stopReason === "error") {
    throw new Error(
      response.errorMessage ?? `Model call failed for ${resolvedModel.id}`
    );
  }

  return contentText(response.content).trim();
}
