package com.harness.agent;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;

import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v02 Spring AI 2.0 最简有状态 AgentSession（单会话非线程安全，并发场景请创建独立会话）：
 *  - 使用 `MessageChatMemoryAdvisor` + `MessageWindowChatMemory` 自动维护多轮对话记忆
 *  - 每个会话生成独立 `conversationId` 实现天然状态隔离
 *  - 实现 `AutoCloseable`，关闭时自动清理该会话记忆并阻止后续误用
 */
public final class AgentSession implements AutoCloseable {
    private final String conversationId = UUID.randomUUID().toString();
    private final String systemPrompt;
    private final ChatMemory chatMemory;
    private final ChatClient chatClient;
    private final AtomicBoolean inFlight = new AtomicBoolean(false);

    private boolean disposed = false;
    private String lastAssistantText;

    private AgentSession(Builder builder) {
        Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;
        this.chatMemory = MessageWindowChatMemory.builder().maxMessages(100).build();

        ChatClient.Builder clientBuilder = ChatClient.builder(builder.model)
                .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build());
        if (!systemPrompt.isBlank()) {
            clientBuilder.defaultSystem(systemPrompt);
        }
        this.chatClient = clientBuilder.build();
    }

    public static Builder builder() {
        return new Builder();
    }

    public List<Message> messages() {
        return List.copyOf(chatMemory.get(conversationId));
    }

    public String getSystemPrompt() {
        return systemPrompt;
    }

    public String getLastAssistantText() {
        return lastAssistantText;
    }

    public void prompt(String userText) {
        if (disposed) {
            throw new IllegalStateException("AgentSession has already been closed.");
        }
        if (!inFlight.compareAndSet(false, true)) {
            throw new IllegalStateException("AgentSession is not thread-safe and does not support concurrent prompt() calls.");
        }
        this.lastAssistantText = null;
        try {
            ChatResponse response = chatClient.prompt()
                    .user(userText)
                    .advisors(spec -> spec.param(ChatMemory.CONVERSATION_ID, conversationId))
                    .call()
                    .chatResponse();
            if (response != null && response.getResult() != null && response.getResult().getOutput() != null) {
                this.lastAssistantText = response.getResult().getOutput().getText();
            }
        } finally {
            inFlight.set(false);
        }
    }

    @Override
    public void close() {
        disposed = true;
        chatMemory.clear(conversationId);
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
