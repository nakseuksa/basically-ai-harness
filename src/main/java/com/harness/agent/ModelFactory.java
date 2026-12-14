package com.harness.agent;

import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.openai.OpenAiChatModel;

import java.time.Duration;
import java.util.function.Function;

/**
 * 统一模型客户端工厂（基于 LangChain4j OpenAI 协议兼容客户端）。
 *
 * 端点解析优先级：
 *  1. 显式配置了 OPENAI_BASE_URL 或 OPENAI_API_KEY（无缝支持 DeepSeek / 通义千问 / 硅基流动 / 本地 Ollama）
 *  2. 否则回退到 OpenRouter（OPENROUTER_API_KEY + https://openrouter.ai/api/v1）
 *
 * 学习与自动化单测时无需调用本工厂，直接注入离线替身 `FauxChatModel` 即可。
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
                    "OPENROUTER_API_KEY 未设置。请在环境变量或 .env 中配置 OPENROUTER_API_KEY，"
                            + "或配置 OPENAI_BASE_URL / OPENAI_API_KEY 接入任意 OpenAI 兼容模型。"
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
        OpenAiChatModel.OpenAiChatModelBuilder builder = OpenAiChatModel.builder()
                .baseUrl(baseUrl)
                .apiKey(apiKey)
                .modelName(modelId)
                .timeout(Duration.ofSeconds(60))
                .maxRetries(2);

        if (maxTokens != null) {
            builder.maxTokens(maxTokens);
        }
        return builder.build();
    }

    /**
     * 纯函数解析当前环境应使用的端点与鉴权信息（便于单元测试验证路由逻辑）。
     */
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
            // 本地 Ollama 等无鉴权端点允许省略 API Key，自动填充占位符
            String resolvedKey = isPresent(openAiApiKey) ? openAiApiKey.trim() : "local-no-key";
            String label = local ? "local-openai-compatible" : "openai-compatible";
            return new EndpointConfig(resolvedBase, resolvedKey, label);
        }

        String openRouterKey = envLookup.apply("OPENROUTER_API_KEY");
        if (isPresent(openRouterKey)) {
            return new EndpointConfig(OPENROUTER_BASE_URL, openRouterKey.trim(), "openrouter");
        }

        throw new IllegalStateException(
                "未检测到可用模型密钥。请在 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY（支持 DeepSeek/通义/Ollama），"
                        + "或配置 OPENROUTER_API_KEY。"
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
