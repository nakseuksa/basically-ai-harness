package com.harness.agent;

import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.openai.OpenAiChatModel;

import java.time.Duration;

/**
 * PART 2: Model client factory (powered by LangChain4j).
 * OpenRouter exposes an OpenAI-compatible endpoint, so we configure
 * OpenAiChatModel with OpenRouter's baseUrl and OPENROUTER_API_KEY.
 */
public final class ModelFactory {
    public static final String OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

    private ModelFactory() {}

    public static ChatModel openRouter(String modelId) {
        return openRouter(modelId, null);
    }

    public static ChatModel openRouter(String modelId, Integer maxTokens) {
        String apiKey = EnvConfig.get("OPENROUTER_API_KEY");
        if (apiKey == null) {
            throw new IllegalStateException(
                    "OPENROUTER_API_KEY is not set. Add it to your environment or .env file."
            );
        }

        OpenAiChatModel.OpenAiChatModelBuilder builder = OpenAiChatModel.builder()
                .baseUrl(OPENROUTER_BASE_URL)
                .apiKey(apiKey)
                .modelName(modelId)
                .timeout(Duration.ofSeconds(60))
                .maxRetries(2);

        if (maxTokens != null) {
            builder.maxTokens(maxTokens);
        }

        return builder.build();
    }
}
