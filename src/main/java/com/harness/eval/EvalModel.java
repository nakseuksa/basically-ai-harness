package com.harness.eval;

import com.harness.agent.ModelFactory;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;

/**
 * PART 2: Eval 模型适配层（基于 LangChain4j ChatModel）。
 * 将一次单轮问答封装为 `callModel(model, prompt) -> String`，
 * 无论底层是 DeepSeek、Ollama、OpenRouter 还是测试替身 FauxChatModel，调用方式完全一致。
 */
public final class EvalModel {
    private static final String SYSTEM_PROMPT =
            "Answer as briefly as possible. One word or number if you can. No punctuation.";

    private EvalModel() {}

    public static ChatModel create(String modelId) {
        return ModelFactory.createDefault(modelId, 64);
    }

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
