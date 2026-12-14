package com.harness.agent;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;

import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * v03 Spring AI 2.0 AgentSession（加入显式 ToolCallback 白名单隔离与内置递归工具调用循环）。
 */
public final class AgentSession implements AutoCloseable {
    private final String conversationId = UUID.randomUUID().toString();
    private final String systemPrompt;
    private final ChatMemory chatMemory;
    private final ChatClient chatClient;
    private final List<String> activeToolNames;

    private boolean disposed = false;
    private String lastAssistantText;

    private AgentSession(Builder builder) {
        Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;
        this.chatMemory = MessageWindowChatMemory.builder().maxMessages(100).build();

        List<ToolCallback> tools = List.copyOf(builder.tools);
        this.activeToolNames = tools.stream()
                .map(cb -> cb.getToolDefinition().name())
                .toList();

        ChatClient.Builder clientBuilder = ChatClient.builder(builder.model)
                .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build());
        if (!systemPrompt.isBlank()) {
            clientBuilder.defaultSystem(systemPrompt);
        }
        if (!tools.isEmpty()) {
            clientBuilder.defaultTools(ToolCallbackProvider.from(tools));
        }
        this.chatClient = clientBuilder.build();
    }

    public static Builder builder() {
        return new Builder();
    }

    public List<Message> messages() {
        return List.copyOf(chatMemory.get(conversationId));
    }

    public List<String> getActiveToolNames() {
        return activeToolNames;
    }

    public String getSystemPrompt() {
        return systemPrompt;
    }

    public String getLastAssistantText() {
        return lastAssistantText;
    }

    private final java.util.concurrent.atomic.AtomicBoolean inFlight = new java.util.concurrent.atomic.AtomicBoolean(false);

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
        private List<ToolCallback> tools = List.of();

        public Builder model(ChatModel model) {
            this.model = model;
            return this;
        }

        public Builder systemPrompt(String systemPrompt) {
            this.systemPrompt = systemPrompt;
            return this;
        }

        public Builder tools(List<ToolCallback> tools) {
            this.tools = tools != null ? List.copyOf(tools) : List.of();
            return this;
        }

        public AgentSession build() {
            return new AgentSession(this);
        }
    }
}
