package com.harness.agent;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.chat.client.ChatClientRequest;
import org.springframework.ai.chat.client.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.MessageChatMemoryAdvisor;
import org.springframework.ai.chat.client.advisor.ToolCallingAdvisor;
import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisorChain;
import org.springframework.ai.chat.memory.ChatMemory;
import org.springframework.ai.chat.memory.MessageWindowChatMemory;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;

/**
 * v08 Spring AI 2.0 完整微内核 AgentSession（记忆 + 护栏短路 + 上下文治理 + 轨迹观测 + 工具拦截）。
 */
public final class AgentSession implements AutoCloseable {
    public static final int TRACE_ADVISOR_ORDER = ToolCallingAdvisor.DEFAULT_ORDER + 300;

    private final String conversationId = UUID.randomUUID().toString();
    private final String systemPrompt;
    private final ChatMemory chatMemory;
    private final ChatClient chatClient;
    private final List<String> activeToolNames;

    private final List<Consumer<AgentEvent>> listeners = new CopyOnWriteArrayList<>();
    private final AtomicInteger completedIterations = new AtomicInteger(0);
    private final AtomicInteger consecutiveToolErrors = new AtomicInteger(0);
    private final java.util.concurrent.atomic.AtomicBoolean inFlight = new java.util.concurrent.atomic.AtomicBoolean(false);

    private boolean disposed = false;
    private boolean aborted = false;
    private String abortReason;
    private Guardrail.AbortKind abortKind;
    private String lastAssistantText;

    private int pendingTurnIndex = 0;
    private AssistantMessage pendingAssistantMessage = null;
    private int pendingToolCount = 0;

    private AgentSession(Builder builder) {
        Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;
        ChatMemory rawMemory = MessageWindowChatMemory.builder().maxMessages(100).build();
        // AUD-008：过滤护栏短路返回的合成 AssistantMessage，防止其污染长期对话记忆
        this.chatMemory = new ChatMemory() {
            @Override
            public void add(String convId, List<Message> messages) {
                List<Message> filtered = messages.stream()
                        .filter(m -> !Boolean.TRUE.equals(m.getMetadata().get(Guardrail.SYNTHETIC_GUARDRAIL_KEY)))
                        .toList();
                if (!filtered.isEmpty()) {
                    rawMemory.add(convId, filtered);
                }
            }

            @Override
            public List<Message> get(String convId) {
                return rawMemory.get(convId);
            }

            @Override
            public void clear(String convId) {
                rawMemory.clear(convId);
            }
        };

        List<ToolInterceptor> interceptors = List.copyOf(builder.toolInterceptors);
        List<ToolCallback> wrappedTools = builder.tools.stream()
                .map(cb -> ToolInterceptor.wrap(cb, interceptors, event -> {
                    if (event instanceof AgentEvent.ToolExecutionEnd end) {
                        if (end.isError()) {
                            consecutiveToolErrors.incrementAndGet();
                        } else {
                            consecutiveToolErrors.set(0);
                        }
                    }
                    emit(event);
                }))
                .toList();
        this.activeToolNames = wrappedTools.stream()
                .map(cb -> cb.getToolDefinition().name())
                .toList();

        List<Advisor> advisors = new ArrayList<>();
        advisors.add(MessageChatMemoryAdvisor.builder(chatMemory).build());
        if (builder.guardrail != null) {
            advisors.add(Guardrail.asAdvisor(
                    builder.guardrail,
                    completedIterations,
                    consecutiveToolErrors,
                    (reason, kind) -> {
                        flushPendingTurn();
                        this.aborted = true;
                        this.abortReason = reason;
                        this.abortKind = kind;
                    }
            ));
        }
        if (builder.maxContextMessages > 0) {
            advisors.add(ContextManager.trimAdvisor(builder.maxContextMessages, builder.onContextTrim));
        }
        advisors.add(createTraceAdvisor());
        advisors.addAll(builder.advisors);

        ChatClient.Builder clientBuilder = ChatClient.builder(builder.model)
                .defaultAdvisors(advisors);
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

    public boolean isAborted() {
        return aborted;
    }

    public String getAbortReason() {
        return abortReason;
    }

    public Guardrail.AbortKind getAbortKind() {
        return abortKind;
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
        this.aborted = false;
        this.abortReason = null;
        this.abortKind = null;
        this.lastAssistantText = null;
        this.completedIterations.set(0);
        this.consecutiveToolErrors.set(0);
        this.pendingTurnIndex = 0;
        this.pendingAssistantMessage = null;
        this.pendingToolCount = 0;

        emit(new AgentEvent.AgentStart());
        try {
            ChatResponse response = chatClient.prompt()
                    .user(userText)
                    .advisors(spec -> spec.param(ChatMemory.CONVERSATION_ID, conversationId))
                    .call()
                    .chatResponse();
            flushPendingTurn();
            if (!aborted && response != null && response.getResult() != null && response.getResult().getOutput() != null) {
                this.lastAssistantText = response.getResult().getOutput().getText();
            }
        } finally {
            emit(new AgentEvent.AgentEnd());
            emit(new AgentEvent.AgentSettled(aborted, abortReason, abortKind));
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

    private void emit(AgentEvent event) {
        for (Consumer<AgentEvent> listener : listeners) {
            listener.accept(event);
        }
    }

    public static final class Builder {
        private ChatModel model;
        private String systemPrompt = ContextManager.SYSTEM_PROMPT;
        private List<ToolCallback> tools = List.of();
        private List<ToolInterceptor> toolInterceptors = List.of();
        private List<Advisor> advisors = List.of();
        private Guardrail guardrail;
        private int maxContextMessages = 0;
        private Runnable onContextTrim;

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

        public Builder toolInterceptors(List<ToolInterceptor> interceptors) {
            this.toolInterceptors = interceptors != null ? List.copyOf(interceptors) : List.of();
            return this;
        }

        public Builder advisors(List<Advisor> advisors) {
            this.advisors = advisors != null ? List.copyOf(advisors) : List.of();
            return this;
        }

        public Builder guardrail(Guardrail guardrail) {
            this.guardrail = guardrail;
            return this;
        }

        public Builder maxContextMessages(int maxContextMessages, Runnable onTrim) {
            this.maxContextMessages = maxContextMessages;
            this.onContextTrim = onTrim;
            return this;
        }

        public AgentSession build() {
            return new AgentSession(this);
        }
    }
}
