package com.harness.agent;

import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v02 最简有状态 AgentSession（单会话非线程安全，并发场景请为每个请求创建独立会话）：
 *  - 维护单个会话专属的多轮对话历史（history），天然隔离不同用户/任务
 *  - 每次调用模型前自动在最前面拼接 SystemMessage，不污染历史记录
 *  - 实现 AutoCloseable，配合 try-with-resources 确保关闭后不可再被误用
 */
public final class AgentSession implements AutoCloseable {
    private final ChatModel model;
    private final String systemPrompt;
    private final List<ChatMessage> history = new ArrayList<>();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private int promptStartIndex = 0;
    private boolean disposed = false;

    private AgentSession(Builder builder) {
        this.model = Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;
    }

    public static Builder builder() {
        return new Builder();
    }

    public List<ChatMessage> messages() {
        return List.copyOf(history);
    }

    public String getSystemPrompt() {
        return systemPrompt;
    }

    public String getLastAssistantText() {
        for (int i = history.size() - 1; i >= promptStartIndex; i--) {
            if (history.get(i) instanceof AiMessage ai && ai.text() != null && !ai.text().isEmpty()) {
                return ai.text();
            }
        }
        return null;
    }

    /**
     * 向会话发送一条用户消息：追加历史 -> 组装 SystemMessage + 历史 -> 调用模型 -> 记录回复。
     */
    public void prompt(String userText) {
        if (disposed) {
            throw new IllegalStateException("AgentSession has already been closed.");
        }
        if (!inFlight.compareAndSet(false, true)) {
            throw new IllegalStateException("AgentSession is not thread-safe and does not support concurrent prompt() calls.");
        }

        try {
            this.promptStartIndex = history.size();
            history.add(UserMessage.from(userText));

            List<ChatMessage> wireMessages = new ArrayList<>(history.size() + 1);
            if (!systemPrompt.isBlank()) {
                wireMessages.add(SystemMessage.from(systemPrompt));
            }
            wireMessages.addAll(history);

            ChatResponse response = model.chat(ChatRequest.builder().messages(wireMessages).build());
            history.add(response.aiMessage());
        } finally {
            inFlight.set(false);
        }
    }

    @Override
    public void close() {
        disposed = true;
    }

    public static final class Builder {
        private ChatModel model;
        private String systemPrompt = ContextManager.SYSTEM_PROMPT;

        public Builder model(ChatModel model) {
            this.model = model;
            return this;
        }

        public Builder systemPrompt(String systemPrompt) {
            this.systemPrompt = systemPrompt;
            return this;
        }

        public AgentSession build() {
            return new AgentSession(this);
        }
    }
}
