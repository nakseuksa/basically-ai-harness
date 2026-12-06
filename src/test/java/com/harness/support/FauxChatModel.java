package com.harness.support;

import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.metadata.ChatGenerationMetadata;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;
import org.springframework.ai.chat.prompt.ChatOptions;
import org.springframework.ai.chat.prompt.Prompt;
import org.springframework.ai.model.tool.ToolCallingChatOptions;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/**
 * Deterministic offline Spring AI `ChatModel` for zero-API-key learning and testing.
 * Returns `ToolCallingChatOptions` from `getDefaultOptions()` so Spring AI's
 * recursive `ToolCallingAdvisor` drives tool loops identically to OpenAiChatModel.
 */
public final class FauxChatModel implements ChatModel {

    private final Deque<Function<Prompt, ChatResponse>> queue = new ArrayDeque<>();
    private final List<Prompt> recordedPrompts = new ArrayList<>();

    public FauxChatModel enqueueText(String text) {
        queue.add(prompt -> textResponse(text));
        return this;
    }

    public FauxChatModel enqueueToolCalls(AssistantMessage.ToolCall... toolCalls) {
        queue.add(prompt -> toolCallResponse(toolCalls));
        return this;
    }

    public FauxChatModel enqueue(Function<Prompt, ChatResponse> responder) {
        queue.add(responder);
        return this;
    }

    public FauxChatModel enqueueFailure(RuntimeException error) {
        queue.add(prompt -> {
            throw error;
        });
        return this;
    }

    public int callCount() {
        return recordedPrompts.size();
    }

    public List<Prompt> recordedPrompts() {
        return List.copyOf(recordedPrompts);
    }

    @Override
    public ChatResponse call(Prompt prompt) {
        recordedPrompts.add(prompt);
        Function<Prompt, ChatResponse> next = queue.poll();
        if (next == null) {
            throw new IllegalStateException("FauxChatModel has no more queued responses (call #"
                    + recordedPrompts.size() + ")");
        }
        return next.apply(prompt);
    }

    @Override
    public ChatOptions getOptions() {
        return ToolCallingChatOptions.builder().build();
    }

    public static ChatResponse textResponse(String text) {
        Generation gen = new Generation(
                new AssistantMessage(text),
                ChatGenerationMetadata.builder().finishReason("stop").build()
        );
        return new ChatResponse(List.of(gen));
    }

    public static ChatResponse toolCallResponse(AssistantMessage.ToolCall... toolCalls) {
        AssistantMessage msg = AssistantMessage.builder()
                .content("")
                .properties(Map.of())
                .toolCalls(List.of(toolCalls))
                .build();
        Generation gen = new Generation(
                msg,
                ChatGenerationMetadata.builder().finishReason("tool_calls").build()
        );
        return new ChatResponse(List.of(gen));
    }

    public static AssistantMessage.ToolCall toolCall(String name, String jsonArguments) {
        return new AssistantMessage.ToolCall(
                "call_" + UUID.randomUUID().toString().substring(0, 8),
                "function",
                name,
                jsonArguments
        );
    }
}
