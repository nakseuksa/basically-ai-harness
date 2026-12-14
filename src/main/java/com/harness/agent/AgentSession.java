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
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * v05 有状态 AgentSession（加入可观测事件流 subscribe / emit；单会话非线程安全）：
 *  - 在循环每个关键节点发出强类型 AgentEvent，彻底打破工具循环“黑盒”
 *  - 通过 try/finally 保证模型异常时也完整发出 AgentEnd / AgentSettled
 *  - close() 时自动清理所有监听器，防止内存泄漏
 */
public final class AgentSession implements AutoCloseable {
    private final String sessionId = UUID.randomUUID().toString();
    private final ChatModel model;
    private final String systemPrompt;
    private final Map<String, ToolDefinition> toolsByName;
    private final List<ToolSpecification> toolSpecifications;
    private final List<ChatMessage> history = new ArrayList<>();
    private final List<Consumer<AgentEvent>> listeners = new CopyOnWriteArrayList<>();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);

    private int promptStartIndex = 0;
    private boolean disposed = false;
    private int completedIterations = 0;

    private AgentSession(Builder builder) {
        this.model = Objects.requireNonNull(builder.model, "model must not be null");
        this.systemPrompt = builder.systemPrompt != null ? builder.systemPrompt : ContextManager.SYSTEM_PROMPT;

        Map<String, ToolDefinition> map = new LinkedHashMap<>();
        List<ToolSpecification> specs = new ArrayList<>();
        for (ToolDefinition tool : builder.tools) {
            if (map.put(tool.name(), tool) != null) {
                throw new IllegalArgumentException("Duplicate tool name registered in AgentSession: \"" + tool.name() + "\"");
            }
            specs.add(tool.specification());
        }
        this.toolsByName = Collections.unmodifiableMap(map);
        this.toolSpecifications = List.copyOf(specs);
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

    public String getLastAssistantText() {
        for (int i = history.size() - 1; i >= promptStartIndex; i--) {
            if (history.get(i) instanceof AiMessage ai && ai.text() != null && !ai.text().isEmpty()) {
                return ai.text();
            }
        }
        return null;
    }

    public void prompt(String userText) {
        if (disposed) {
            throw new IllegalStateException("AgentSession has already been closed.");
        }
        if (!inFlight.compareAndSet(false, true)) {
            throw new IllegalStateException("AgentSession is not thread-safe and does not support concurrent prompt() calls.");
        }

        this.completedIterations = 0;
        this.promptStartIndex = history.size();
        history.add(UserMessage.from(userText));

        emit(new AgentEvent.AgentStart());
        boolean failed = false;
        String failureReason = null;

        try {
            while (true) {
                List<ChatMessage> contextMessages = List.copyOf(history);
                int turnIndex = completedIterations + 1;
                emit(new AgentEvent.TurnStart(turnIndex, contextMessages.size()));

                List<ChatMessage> wireMessages = new ArrayList<>(contextMessages.size() + 1);
                if (!systemPrompt.isBlank()) {
                    wireMessages.add(SystemMessage.from(systemPrompt));
                }
                wireMessages.addAll(contextMessages);

                ChatRequest.Builder requestBuilder = ChatRequest.builder().messages(wireMessages);
                if (!toolSpecifications.isEmpty()) {
                    requestBuilder.toolSpecifications(toolSpecifications);
                }

                ChatResponse response = model.chat(requestBuilder.build());
                AiMessage aiMessage = response.aiMessage();
                history.add(aiMessage);

                emit(new AgentEvent.AssistantResponse(aiMessage, response.finishReason()));

                if (!aiMessage.hasToolExecutionRequests()) {
                    completedIterations++;
                    emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, 0));
                    break;
                }

                List<ToolExecutionRequest> requests = aiMessage.toolExecutionRequests();
                for (ToolExecutionRequest request : requests) {
                    emit(new AgentEvent.ToolExecutionStart(request));

                    ToolDefinition tool = toolsByName.get(request.name());
                    String resultText;
                    boolean isError = false;

                    if (tool == null) {
                        resultText = "Error: Unknown tool \"" + request.name() + "\". Available tools: "
                                + toolsByName.keySet();
                        isError = true;
                    } else {
                        try {
                            dev.langchain4j.service.tool.ToolExecutionResult execResult = tool.executor()
                                    .executeWithContext(
                                            request,
                                            dev.langchain4j.invocation.InvocationContext.builder()
                                                    .chatMemoryId(sessionId)
                                                    .build()
                                    );
                            resultText = execResult.resultText() != null ? execResult.resultText() : "";
                            isError = execResult.isError();
                        } catch (Exception err) {
                            Throwable root = unwrap(err);
                            resultText = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                            isError = true;
                        }
                    }

                    history.add(ToolExecutionResultMessage.from(request, resultText));
                    emit(new AgentEvent.ToolExecutionEnd(request, resultText, isError));
                }

                completedIterations++;
                emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, requests.size()));
            }
        } catch (RuntimeException err) {
            failed = true;
            failureReason = err.getMessage() != null ? err.getMessage() : err.toString();
            throw err;
        } finally {
            emit(new AgentEvent.AgentEnd(history.size()));
            emit(new AgentEvent.AgentSettled(failed, failureReason));
            inFlight.set(false);
        }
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

        public AgentSession build() {
            return new AgentSession(this);
        }
    }
}
