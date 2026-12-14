package com.harness.agent;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.ChatClientRequest;
import org.springframework.ai.chat.client.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.client.advisor.ToolCallingAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisorChain;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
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
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/**
 * v05 Spring AI 2.0 AgentSession（加入内层 HarnessTraceAdvisor 与事件流 subscribe/emit）。
 */
public final class AgentSession implements AutoCloseable {
    public static final int TRACE_ADVISOR_ORDER = ToolCallingAdvisor.DEFAULT_ORDER + 300;
    private static final ObjectMapper JSON = new ObjectMapper();

    private final String conversationId = UUID.randomUUID().toString();
    private final String systemPrompt;
    private final ChatMemory chatMemory;
    private final ChatClient chatClient;
    private final List<String> activeToolNames;
    private final List<Consumer<AgentEvent>> listeners = new CopyOnWriteArrayList<>();

    private boolean disposed = false;
    private String lastAssistantText;
    private int pendingTurnIndex = 0;
    private AssistantMessage pendingAssistantMessage = null;
    private int pendingToolCount = 0;

    private AgentSession(Builder builder) {
        Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;
        this.chatMemory = MessageWindowChatMemory.builder().maxMessages(100).build();

        List<ToolCallback> wrappedTools = builder.tools.stream()
                .map(this::wrapObservableTool)
                .toList();
        this.activeToolNames = wrappedTools.stream()
                .map(cb -> cb.getToolDefinition().name())
                .toList();

        ChatClient.Builder clientBuilder = ChatClient.builder(builder.model)
                .defaultAdvisors(
                        MessageChatMemoryAdvisor.builder(chatMemory).build(),
                        createTraceAdvisor()
                );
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

    public Runnable subscribe(Consumer<AgentEvent> listener) {
        listeners.add(listener);
        return () -> listeners.remove(listener);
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
        this.pendingTurnIndex = 0;
        this.pendingAssistantMessage = null;
        this.pendingToolCount = 0;

        emit(new AgentEvent.AgentStart());
        boolean failed = false;
        String failureReason = null;
        try {
            ChatResponse response = chatClient.prompt()
                    .user(userText)
                    .advisors(spec -> spec.param(ChatMemory.CONVERSATION_ID, conversationId))
                    .call()
                    .chatResponse();
            flushPendingTurn();
            if (response != null && response.getResult() != null && response.getResult().getOutput() != null) {
                this.lastAssistantText = response.getResult().getOutput().getText();
            }
        } catch (RuntimeException err) {
            failed = true;
            failureReason = err.getMessage() != null ? err.getMessage() : err.toString();
            throw err;
        } finally {
            emit(new AgentEvent.AgentEnd());
            emit(new AgentEvent.AgentSettled(failed, failureReason));
            inFlight.set(false);
        }
    }

    @Override
    public void close() {
        disposed = true;
        listeners.clear();
        chatMemory.clear(conversationId);
    }

    private CallAdvisor createTraceAdvisor() {
        return new CallAdvisor() {
            @Override
            public String getName() {
                return "HarnessTraceAdvisor";
            }

            @Override
            public int getOrder() {
                return TRACE_ADVISOR_ORDER;
            }

            @Override
            public ChatClientResponse adviseCall(ChatClientRequest request, CallAdvisorChain chain) {
                flushPendingTurn();

                int turnIndex = pendingTurnIndex + 1;
                int nonSystemCount = (int) request.prompt().getInstructions().stream()
                        .filter(m -> !(m instanceof SystemMessage))
                        .count();
                emit(new AgentEvent.TurnStart(turnIndex, nonSystemCount));

                ChatClientResponse response = chain.nextCall(request);
                ChatResponse chatResponse = response.chatResponse();
                AssistantMessage assistantMessage = (chatResponse != null && chatResponse.getResult() != null)
                        ? chatResponse.getResult().getOutput()
                        : new AssistantMessage("");
                String finishReason = (chatResponse != null
                        && chatResponse.getResult() != null
                        && chatResponse.getResult().getMetadata() != null
                        && chatResponse.getResult().getMetadata().getFinishReason() != null)
                        ? chatResponse.getResult().getMetadata().getFinishReason()
                        : (assistantMessage.hasToolCalls() ? "tool_calls" : "stop");

                emit(new AgentEvent.AssistantResponse(assistantMessage, finishReason));

                pendingTurnIndex = turnIndex;
                pendingAssistantMessage = assistantMessage;
                pendingToolCount = assistantMessage.hasToolCalls() ? assistantMessage.getToolCalls().size() : 0;
                return response;
            }
        };
    }

    private void flushPendingTurn() {
        if (pendingAssistantMessage != null) {
            AssistantMessage msg = pendingAssistantMessage;
            int idx = pendingTurnIndex;
            int count = pendingToolCount;
            pendingAssistantMessage = null;
            pendingToolCount = 0;
            emit(new AgentEvent.TurnEnd(idx, msg, count));
        }
    }

    private ToolCallback wrapObservableTool(ToolCallback delegate) {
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
                String name = delegate.getToolDefinition().name();
                String args = toolInput != null ? toolInput : "{}";
                emit(new AgentEvent.ToolExecutionStart(name, args));
                String result;
                boolean isError = false;
                try {
                    String raw = toolContext != null
                            ? delegate.call(args, toolContext)
                            : delegate.call(args);
                    result = unwrapJsonString(raw);
                } catch (Exception err) {
                    Throwable root = unwrap(err);
                    result = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                    isError = true;
                }
                emit(new AgentEvent.ToolExecutionEnd(name, args, result, isError));
                return result;
            }
        };
    }

    private void emit(AgentEvent event) {
        for (Consumer<AgentEvent> listener : listeners) {
            listener.accept(event);
        }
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
