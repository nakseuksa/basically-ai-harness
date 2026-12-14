package com.harness.agent;

import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.openai.OpenAiChatModel;
import org.springframework.ai.openai.OpenAiChatOptions;

import java.time.Duration;
import java.util.function.Function;

/**
 * Spring AI 2.0 多端点 ChatModel 工厂。
 * 端点解析优先级：
 *  1. OPENAI_BASE_URL / OPENAI_API_KEY（支持 DeepSeek / 通义千问 / 硅基流动 / 本地 Ollama）
 *  2. OPENROUTER_API_KEY（回退至 OpenRouter）
 */
public final class ModelFactory {
    public static final String OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";
    public static final String OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

    public record EndpointConfig(String baseUrl, String apiKey, String providerLabel) {}

    private ModelFactory() {}

    public static ChatModel createDefault(String modelId) {
        return createDefault(modelId, null);
    }

    public static ChatModel createDefault(String modelId, Integer maxTokens) {
        EndpointConfig endpoint = resolveEndpoint(EnvConfig::get);
        System.err.printf("[ModelFactory] provider=%s baseUrl=%s model=%s%n",
                endpoint.providerLabel(), endpoint.baseUrl(), modelId);
        if (!"openrouter".equals(endpoint.providerLabel()) && modelId != null && modelId.contains("/")) {
            System.err.printf("[ModelFactory] WARNING: model '%s' looks like an OpenRouter slug (provider/model). "
                    + "For custom OPENAI_BASE_URL endpoints (e.g. DeepSeek/Ollama), set MODEL explicitly.%n", modelId);
        }
        return openAiCompatible(endpoint.baseUrl(), endpoint.apiKey(), modelId, maxTokens);
    }

    public static ChatModel openRouter(String modelId) {
        return openRouter(modelId, null);
    }

    public static ChatModel openRouter(String modelId, Integer maxTokens) {
        String apiKey = EnvConfig.get("OPENROUTER_API_KEY");
        if (apiKey == null) {
            throw new IllegalStateException(
                    "OPENROUTER_API_KEY 未设置。请在 .env 中配置 OPENROUTER_API_KEY 或 OPENAI_BASE_URL / OPENAI_API_KEY。"
            );
        }
        return openAiCompatible(OPENROUTER_BASE_URL, apiKey, modelId, maxTokens);
    }

    public static ChatModel openAiCompatible(
            String baseUrl,
            String apiKey,
            String modelId,
            Integer maxTokens
    ) {
        OpenAiChatOptions.Builder optionsBuilder = OpenAiChatOptions.builder()
                .baseUrl(baseUrl)
                .apiKey(apiKey)
                .model(modelId)
                .timeout(Duration.ofSeconds(60))
                .maxRetries(2);

        if (maxTokens != null) {
            optionsBuilder.maxTokens(maxTokens);
        }

        return OpenAiChatModel.builder()
                .options(optionsBuilder.build())
                .build();
    }

    public static EndpointConfig resolveEndpoint(Function<String, String> envLookup) {
        String openAiBaseUrl = envLookup.apply("OPENAI_BASE_URL");
        String openAiApiKey = envLookup.apply("OPENAI_API_KEY");

        if (isPresent(openAiBaseUrl) || isPresent(openAiApiKey)) {
            String resolvedBase = isPresent(openAiBaseUrl) ? openAiBaseUrl.trim() : OPENAI_DEFAULT_BASE_URL;
            boolean local = isLocalEndpoint(resolvedBase);
            if (!isPresent(openAiApiKey) && !local) {
                throw new IllegalStateException(
                        "已配置远端 OPENAI_BASE_URL (" + resolvedBase + ")，但未设置 OPENAI_API_KEY。"
                                + "仅 localhost / 127.0.0.1 本地端点允许省略密钥。"
                );
            }
            String resolvedKey = isPresent(openAiApiKey) ? openAiApiKey.trim() : "local-no-key";
            String label = local ? "local-openai-compatible" : "openai-compatible";
            return new EndpointConfig(resolvedBase, resolvedKey, label);
        }

        String openRouterKey = envLookup.apply("OPENROUTER_API_KEY");
        if (isPresent(openRouterKey)) {
            return new EndpointConfig(OPENROUTER_BASE_URL, openRouterKey.trim(), "openrouter");
        }

        throw new IllegalStateException(
                "未检测到可用模型密钥。请在 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY 或 OPENROUTER_API_KEY。"
        );
    }

    private static boolean isLocalEndpoint(String url) {
        try {
            String host = java.net.URI.create(url).getHost();
            return "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host) || "::1".equals(host) || "[::1]".equals(host);
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isPresent(String value) {
        return value != null && !value.isBlank();
    }
}
