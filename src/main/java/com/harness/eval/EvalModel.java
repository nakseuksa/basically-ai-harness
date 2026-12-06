package com.harness.eval;

import com.harness.agent.ModelFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.model.ChatModel;

/**
 * PART 2: The model (powered by Spring AI ChatClient + ChatModel).
 * Swap any Spring AI ChatModel (OpenRouter via OpenAiChatModel, Anthropic,
 * Gemini, Ollama, or FauxChatModel in tests).
 */
public final class EvalModel {
    private static final String SYSTEM_PROMPT =
            "Answer as briefly as possible. One word or number if you can. No punctuation.";

    private EvalModel() {}

    public static ChatModel openRouter(String modelId) {
        return ModelFactory.openRouter(modelId, 64);
    }

    public static String callModel(ChatModel model, String prompt) {
        String content = ChatClient.create(model)
                .prompt()
                .system(SYSTEM_PROMPT)
                .user(prompt)
                .call()
                .content();
        return content == null ? "" : content.trim();
    }
}
