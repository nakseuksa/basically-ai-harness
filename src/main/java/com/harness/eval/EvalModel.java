package com.harness.eval;

import com.harness.agent.ModelFactory;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;

/**
 * PART 2: The model (powered by LangChain4j ChatModel).
 * Takes a prompt, returns a trimmed string. Swap any LangChain4j ChatModel
 * (OpenRouter, Anthropic, Gemini, Ollama, or FauxChatModel in tests).
 */
public final class EvalModel {
    private static final String SYSTEM_PROMPT =
            "Answer as briefly as possible. One word or number if you can. No punctuation.";

    private EvalModel() {}

    public static ChatModel openRouter(String modelId) {
        return ModelFactory.openRouter(modelId, 64);
    }

    public static String callModel(ChatModel model, String prompt) {
        ChatRequest request = ChatRequest.builder()
                .messages(
                        SystemMessage.from(SYSTEM_PROMPT),
                        UserMessage.from(prompt)
                )
                .build();
        ChatResponse response = model.chat(request);
        String text = response.aiMessage() != null ? response.aiMessage().text() : "";
        return text == null ? "" : text.trim();
    }
}
