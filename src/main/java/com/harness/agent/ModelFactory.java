package com.harness.agent;

import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.openai.OpenAiChatModel;
import org.springframework.ai.openai.OpenAiChatOptions;

import java.time.Duration;

/**
 * PART 2: Spring AI 2.0 ChatModel factory for OpenRouter.
 * In Spring AI 2.0, OpenAiChatModel uses the official OpenAI Java SDK under the hood
 * and accepts baseUrl / apiKey / model directly via OpenAiChatOptions.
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

        OpenAiChatOptions.Builder optionsBuilder = OpenAiChatOptions.builder()
                .baseUrl(OPENROUTER_BASE_URL)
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
}
