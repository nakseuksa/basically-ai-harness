package com.harness.agent;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;
import org.springframework.ai.tool.definition.ToolDefinition;
import org.springframework.ai.tool.metadata.ToolMetadata;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * v04 Spring AI 2.0 AgentSession（加入安全工具包装器：捕获异常解包根因反馈给模型，支持错误自愈）。
 */
public final class AgentSession implements AutoCloseable {
    private static final ObjectMapper JSON = new ObjectMapper();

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

        List<ToolCallback> wrappedTools = builder.tools.stream()
                .map(AgentSession::wrapSafeTool)
                .toList();
        this.activeToolNames = wrappedTools.stream()
                .map(cb -> cb.getToolDefinition().name())
                .toList();

        ChatClient.Builder clientBuilder = ChatClient.builder(builder.model)
                .defaultAdvisors(MessageChatMemoryAdvisor.builder(chatMemory).build());
        if (!systemPrompt.isBlank()) {
            clientBuilder.defaultSystem(systemPrompt);
        }
        if (!wrappedTools.isEmpty()) {
            clientBuilder.defaultTools(ToolCallbackProvider.from(wrappedTools));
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

    private static ToolCallback wrapSafeTool(ToolCallback delegate) {
        return new ToolCallback() {
            @Override
            public ToolDefinition getToolDefinition() {
                return delegate.getToolDefinition();
            }

            @Override
            public ToolMetadata getToolMetadata() {
                return delegate.getToolMetadata();
            }

            @Override
            public String call(String toolInput) {
                return call(toolInput, null);
            }

            @Override
            public String call(String toolInput, ToolContext toolContext) {
                try {
                    String raw = toolContext != null
                            ? delegate.call(toolInput, toolContext)
                            : delegate.call(toolInput);
                    return unwrapJsonString(raw);
                } catch (Exception err) {
                    Throwable root = unwrap(err);
                    return "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                }
            }
        };
    }

    private static String unwrapJsonString(String raw) {
        if (raw == null) return "";
        if (raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
            try {
                return JSON.readValue(raw, String.class);
            } catch (Exception ignored) {
                return raw;
            }
        }
        return raw;
    }

    private static Throwable unwrap(Throwable t) {
        Throwable cur = t;
        while (cur.getCause() != null && cur.getCause() != cur) {
            cur = cur.getCause();
        }
        return cur;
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
