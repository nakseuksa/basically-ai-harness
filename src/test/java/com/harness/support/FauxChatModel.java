package com.harness.support;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;
import dev.langchain4j.model.output.FinishReason;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;

/**
 * Deterministic offline LangChain4j ChatModel for zero-API-key learning and testing
 * (Java counterpart to Pi AI's `fauxProvider()`).
 */
public final class FauxChatModel implements ChatModel {

    private final Deque<Function<ChatRequest, ChatResponse>> queue = new ArrayDeque<>();
    private final List<ChatRequest> recordedRequests = new ArrayList<>();

    public FauxChatModel enqueueText(String text) {
        queue.add(req -> textResponse(text));
        return this;
    }

    public FauxChatModel enqueueToolCalls(ToolExecutionRequest... requests) {
        queue.add(req -> toolCallResponse(requests));
        return this;
    }

    public FauxChatModel enqueue(Function<ChatRequest, ChatResponse> responder) {
        queue.add(responder);
        return this;
    }

    public FauxChatModel enqueueFailure(RuntimeException error) {
        queue.add(req -> {
            throw error;
        });
        return this;
    }

    public int callCount() {
        return recordedRequests.size();
    }

    public List<ChatRequest> recordedRequests() {
        return List.copyOf(recordedRequests);
    }

    @Override
    public ChatResponse doChat(ChatRequest request) {
        recordedRequests.add(request);
        Function<ChatRequest, ChatResponse> next = queue.poll();
        if (next == null) {
            throw new IllegalStateException("FauxChatModel has no more queued responses (call #"
                    + recordedRequests.size() + ")");
        }
        return next.apply(request);
    }

    public static ChatResponse textResponse(String text) {
        return ChatResponse.builder()
                .aiMessage(AiMessage.from(text))
                .finishReason(FinishReason.STOP)
                .build();
    }

    public static ChatResponse toolCallResponse(ToolExecutionRequest... requests) {
        return ChatResponse.builder()
                .aiMessage(AiMessage.from(List.of(requests)))
                .finishReason(FinishReason.TOOL_EXECUTION)
                .build();
    }

    public static ToolExecutionRequest toolCall(String name, String jsonArguments) {
        return ToolExecutionRequest.builder()
                .id("call_" + UUID.randomUUID().toString().substring(0, 8))
                .name(name)
                .arguments(jsonArguments)
                .build();
    }
}
