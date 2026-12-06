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
 * Stateful AgentSession built natively on Spring AI 2.0:
 *  - `ChatClient` + built-in recursive `ToolCallingAdvisor` drives the tool loop
 *  - `MessageChatMemoryAdvisor` + `MessageWindowChatMemory` retains multi-turn history
 *  - Inner `CallAdvisor` chain runs Guardrails, Context Trimming, and Trace events on every turn
 *  - `ToolCallback` decorators enforce permission gates, redaction, and tool error recovery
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

    private boolean disposed = false;
    private boolean aborted = false;
    private String abortReason;
    private Guardrail.AbortKind abortKind;
    private String lastAssistantText;

    // Per-turn tracking so TurnEnd is emitted cleanly after all tool calls of that turn finish
    private int pendingTurnIndex = 0;
    private AssistantMessage pendingAssistantMessage = null;
    private int pendingToolCount = 0;

    private AgentSession(Builder builder) {
        Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;

        this.chatMemory = MessageWindowChatMemory.builder()
                .maxMessages(100)
                .build();

        List<ToolInterceptor> interceptors = List.copyOf(builder.toolInterceptors);
        List<ToolCallback> wrappedTools = builder.tools.stream()
                .map(cb -> ToolInterceptor.wrap(cb, interceptors, this::emit))
                .toList();
        this.activeToolNames = wrappedTools.stream()
                .map(cb -> cb.getToolDefinition().name())
                .toList();

        List<Advisor> advisors = new ArrayList<>();
        // 1. Outer advisor: multi-turn conversation memory (order < ToolCallingAdvisor.DEFAULT_ORDER)
        advisors.add(MessageChatMemoryAdvisor.builder(chatMemory).build());

        // 2. Inner advisor: composable guardrails (short-circuits before extra LLM calls)
        if (builder.guardrail != null) {
            advisors.add(Guardrail.asAdvisor(
                    builder.guardrail,
                    completedIterations,
                    (reason, kind) -> {
                        flushPendingTurn();
                        this.aborted = true;
                        this.abortReason = reason;
                        this.abortKind = kind;
                    }
            ));
        }

        // 3. Inner advisor: context window trimming (runs before every LLM call)
        if (builder.maxContextMessages > 0) {
            advisors.add(ContextManager.trimAdvisor(builder.maxContextMessages, builder.onContextTrim));
        }

        // 4. Inner advisor: observability event stream
        advisors.add(createTraceAdvisor());

        // 5. Additional user-provided Spring AI advisors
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

        this.aborted = false;
        this.abortReason = null;
        this.abortKind = null;
        this.completedIterations.set(0);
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

            if (response != null && response.getResult() != null && response.getResult().getOutput() != null) {
                this.lastAssistantText = response.getResult().getOutput().getText();
            }
        } finally {
            emit(new AgentEvent.AgentEnd());
            emit(new AgentEvent.AgentSettled(aborted, abortReason, abortKind));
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
                // Close out previous turn (after its tool calls finished) before starting the next turn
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
                pendingToolCount = assistantMessage.hasToolCalls()
                        ? assistantMessage.getToolCalls().size()
                        : 0;

                return response;
            }
        };
    }

    private void flushPendingTurn() {
        if (pendingAssistantMessage != null) {
            AssistantMessage msg = pendingAssistantMessage;
            int idx = pendingTurnIndex;
            int tools = pendingToolCount;
            pendingAssistantMessage = null;
            pendingToolCount = 0;
            emit(new AgentEvent.TurnEnd(idx, msg, tools));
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
