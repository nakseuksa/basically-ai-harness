package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/**
 * Stateful LangChain4j AgentSession (Java counterpart to Pi's AgentSession).
 * Owns conversation history, active tools, lifecycle extensions, event streaming,
 * and clean abort handling. Implements AutoCloseable for deterministic disposal.
 */
public final class AgentSession implements AutoCloseable {
    private final String sessionId = UUID.randomUUID().toString();
    private final ChatModel model;
    private final String systemPrompt;
    private final Map<String, ToolDefinition> toolsByName;
    private final List<ToolSpecification> toolSpecifications;
    private final List<HarnessExtension> extensions;

    private final List<ChatMessage> history = new ArrayList<>();
    private final List<Consumer<AgentEvent>> listeners = new CopyOnWriteArrayList<>();

    private boolean disposed = false;
    private boolean aborted = false;
    private String abortReason;
    private HarnessExtension.AbortKind abortKind;
    private int completedIterations = 0;

    private AgentSession(Builder builder) {
        this.model = Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;

        Map<String, ToolDefinition> map = new LinkedHashMap<>();
        List<ToolSpecification> specs = new ArrayList<>();
        for (ToolDefinition tool : builder.tools) {
            map.put(tool.name(), tool);
            specs.add(tool.specification());
        }
        this.toolsByName = Collections.unmodifiableMap(map);
        this.toolSpecifications = List.copyOf(specs);
        this.extensions = List.copyOf(builder.extensions);
    }

    public static Builder builder() {
        return new Builder();
    }

    public Runnable subscribe(Consumer<AgentEvent> listener) {
        listeners.add(listener);
        return () -> listeners.remove(listener);
    }

    public List<ChatMessage> messages() {
        return List.copyOf(history);
    }

    public List<String> getActiveToolNames() {
        return List.copyOf(toolsByName.keySet());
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

    public HarnessExtension.AbortKind getAbortKind() {
        return abortKind;
    }

    public String getLastAssistantText() {
        for (int i = history.size() - 1; i >= 0; i--) {
            if (history.get(i) instanceof AiMessage ai && ai.text() != null && !ai.text().isEmpty()) {
                return ai.text();
            }
        }
        return null;
    }

    /**
     * Sends a user prompt into the session and runs the LangChain4j tool-calling loop
     * until the model answers directly or an extension aborts the run.
     */
    public void prompt(String userText) {
        if (disposed) {
            throw new IllegalStateException("AgentSession has already been closed.");
        }

        // Reset per-prompt abort state while preserving multi-turn conversation history
        this.aborted = false;
        this.abortReason = null;
        this.abortKind = null;
        this.completedIterations = 0;

        history.add(UserMessage.from(userText));

        HarnessExtension.SessionContext ctx = new HarnessExtension.SessionContext() {
            @Override
            public int completedIterations() {
                return completedIterations;
            }

            @Override
            public List<ChatMessage> messages() {
                return List.copyOf(history);
            }

            @Override
            public boolean isAborted() {
                return aborted;
            }

            @Override
            public void abort(String reason, HarnessExtension.AbortKind kind) {
                aborted = true;
                abortReason = reason;
                abortKind = kind != null ? kind : HarnessExtension.AbortKind.GUARDRAIL;
            }
        };

        emit(new AgentEvent.AgentStart());

        while (!aborted) {
            // 1. Run `onContext` extensions (context trimming & pre-call guardrails)
            List<ChatMessage> contextMessages = List.copyOf(history);
            for (HarnessExtension ext : extensions) {
                contextMessages = ext.onContext(contextMessages, ctx);
                if (aborted) break;
            }
            if (aborted) break;

            int turnIndex = completedIterations + 1;
            emit(new AgentEvent.TurnStart(turnIndex, contextMessages.size()));

            // 2. Build LangChain4j ChatRequest with leading SystemMessage + declared tools
            List<ChatMessage> wireMessages = new ArrayList<>(contextMessages.size() + 1);
            if (!systemPrompt.isBlank()) {
                wireMessages.add(SystemMessage.from(systemPrompt));
            }
            wireMessages.addAll(contextMessages);

            ChatRequest.Builder requestBuilder = ChatRequest.builder()
                    .messages(wireMessages);
            if (!toolSpecifications.isEmpty()) {
                requestBuilder.toolSpecifications(toolSpecifications);
            }

            ChatResponse response = model.chat(requestBuilder.build());
            AiMessage aiMessage = response.aiMessage();
            history.add(aiMessage);

            emit(new AgentEvent.AssistantResponse(aiMessage, response.finishReason()));

            // 3. Final answer (no tool calls)
            if (!aiMessage.hasToolExecutionRequests()) {
                completedIterations++;
                emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, 0));
                for (HarnessExtension ext : extensions) {
                    ext.onTurnEnd(completedIterations, List.copyOf(history), ctx);
                }
                break;
            }

            // 4. Execute requested tool calls sequentially (safe for shared browser session)
            List<ToolExecutionRequest> requests = aiMessage.toolExecutionRequests();
            for (ToolExecutionRequest request : requests) {
                emit(new AgentEvent.ToolExecutionStart(request));

                HarnessExtension.ToolCallDecision decision = HarnessExtension.ToolCallDecision.allow();
                for (HarnessExtension ext : extensions) {
                    decision = ext.beforeToolCall(request, ctx);
                    if (decision instanceof HarnessExtension.ToolCallDecision.Block) {
                        break;
                    }
                }

                String resultText;
                boolean isError = false;

                if (decision instanceof HarnessExtension.ToolCallDecision.Block block) {
                    resultText = "Blocked: " + block.reason();
                    isError = true;
                } else {
                    ToolDefinition tool = toolsByName.get(request.name());
                    if (tool == null) {
                        resultText = "Unknown tool: \"" + request.name() + "\"";
                        isError = true;
                    } else {
                        try {
                            String executed = tool.executor().execute(request, sessionId);
                            resultText = executed != null ? executed : "";
                        } catch (Exception err) {
                            Throwable root = unwrap(err);
                            resultText = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                            isError = true;
                        }
                    }
                }

                ToolExecutionResultMessage resultMessage = ToolExecutionResultMessage.from(request, resultText);
                for (HarnessExtension ext : extensions) {
                    ToolExecutionResultMessage updated = ext.afterToolResult(request, resultMessage, ctx);
                    if (updated != null) {
                        resultMessage = updated;
                    }
                }

                history.add(resultMessage);
                emit(new AgentEvent.ToolExecutionEnd(request, resultMessage.text(), isError));
            }

            completedIterations++;
            emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, requests.size()));
            for (HarnessExtension ext : extensions) {
                ext.onTurnEnd(completedIterations, List.copyOf(history), ctx);
            }
        }

        emit(new AgentEvent.AgentEnd(history.size()));
        emit(new AgentEvent.AgentSettled(aborted, abortReason, abortKind));
    }

    @Override
    public void close() {
        disposed = true;
        listeners.clear();
    }

    private void emit(AgentEvent event) {
        for (Consumer<AgentEvent> listener : listeners) {
            listener.accept(event);
        }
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
        private List<ToolDefinition> tools = List.of();
        private List<HarnessExtension> extensions = List.of();

        public Builder model(ChatModel model) {
            this.model = model;
            return this;
        }

        public Builder systemPrompt(String systemPrompt) {
            this.systemPrompt = systemPrompt;
            return this;
        }

        public Builder tools(List<ToolDefinition> tools) {
            this.tools = tools != null ? List.copyOf(tools) : List.of();
            return this;
        }

        public Builder extensions(List<HarnessExtension> extensions) {
            this.extensions = extensions != null ? List.copyOf(extensions) : List.of();
            return this;
        }

        public AgentSession build() {
            return new AgentSession(this);
        }
    }
}
