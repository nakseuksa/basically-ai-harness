package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.invocation.InvocationContext;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;
import dev.langchain4j.service.tool.ToolExecutionResult;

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
 * v06 微内核 AgentSession（完整支持 HarnessExtension 四大生命周期切面与安全中止）：
 *  - onContext       -> 调模型前上下文改写/检查
 *  - beforeToolCall  -> 权限门禁，拦截危险工具调用
 *  - afterToolResult -> 脱敏/截断/副作用处理
 *  - onTurnEnd       -> 轮次结束检查与早停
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
    private final java.util.concurrent.atomic.AtomicBoolean inFlight = new java.util.concurrent.atomic.AtomicBoolean(false);

    private int promptStartIndex = 0;
    private boolean disposed = false;
    private boolean aborted = false;
    private String abortReason;
    private HarnessExtension.AbortKind abortKind;
    private int completedIterations = 0;
    private int consecutiveToolErrors = 0;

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

        this.aborted = false;
        this.abortReason = null;
        this.abortKind = null;
        this.completedIterations = 0;
        this.consecutiveToolErrors = 0;
        this.promptStartIndex = history.size();

        history.add(UserMessage.from(userText));

        HarnessExtension.SessionContext ctx = new HarnessExtension.SessionContext() {
            @Override
            public int completedIterations() {
                return completedIterations;
            }

            @Override
            public int consecutiveToolErrors() {
                return consecutiveToolErrors;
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
        boolean threw = false;
        String thrownMessage = null;

        try {
            while (!aborted) {
                // 1. 执行 onContext 扩展链（摘要压缩、护栏检查、滑动裁剪）
                List<ChatMessage> contextMessages = List.copyOf(history);
                for (HarnessExtension ext : extensions) {
                    contextMessages = ext.onContext(contextMessages, ctx);
                    if (aborted) break;
                }
                if (aborted) break;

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

                // 2. 无工具调用 -> 本轮直接给出最终回答
                if (!aiMessage.hasToolExecutionRequests()) {
                    completedIterations++;
                    emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, 0));
                    for (HarnessExtension ext : extensions) {
                        ext.onTurnEnd(completedIterations, List.copyOf(history), ctx);
                    }
                    break;
                }

                // 3. 逐个执行工具调用（前置门禁 beforeToolCall -> 执行 -> 后置加工 afterToolResult）
                List<ToolExecutionRequest> requests = aiMessage.toolExecutionRequests();
                int executedCount = 0;
                for (ToolExecutionRequest request : requests) {
                    if (aborted) {
                        history.add(ToolExecutionResultMessage.from(
                                request,
                                "Skipped: session aborted" + (abortReason != null ? " (" + abortReason + ")" : "")
                        ));
                        continue;
                    }

                    executedCount++;
                    emit(new AgentEvent.ToolExecutionStart(request));

                    HarnessExtension.ToolCallDecision decision = HarnessExtension.ToolCallDecision.allow();
                    for (HarnessExtension ext : extensions) {
                        decision = ext.beforeToolCall(request, ctx);
                        if (aborted || decision instanceof HarnessExtension.ToolCallDecision.Block) {
                            break;
                        }
                    }

                    String resultText;
                    boolean isError = false;

                    if (aborted) {
                        resultText = "Aborted: " + (abortReason != null ? abortReason : "aborted by extension");
                        isError = true;
                    } else if (decision instanceof HarnessExtension.ToolCallDecision.Block block) {
                        resultText = "Blocked: " + block.reason();
                        isError = true;
                    } else {
                        ToolDefinition tool = toolsByName.get(request.name());
                        if (tool == null) {
                            resultText = "Error: Unknown tool \"" + request.name() + "\". Available tools: "
                                    + toolsByName.keySet();
                            isError = true;
                        } else {
                            try {
                                ToolExecutionResult execResult = tool.executor().executeWithContext(
                                        request,
                                        InvocationContext.builder().chatMemoryId(sessionId).build()
                                );
                                resultText = execResult.resultText() != null ? execResult.resultText() : "";
                                isError = execResult.isError();
                            } catch (Exception err) {
                                Throwable root = unwrap(err);
                                resultText = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                                isError = true;
                            }
                        }
                    }

                    consecutiveToolErrors = isError ? consecutiveToolErrors + 1 : 0;

                    ToolExecutionResultMessage resultMessage = ToolExecutionResultMessage.from(request, resultText);
                    if (!aborted) {
                        for (HarnessExtension ext : extensions) {
                            ToolExecutionResultMessage updated = ext.afterToolResult(request, resultMessage, ctx);
                            if (updated != null) {
                                resultMessage = updated;
                            }
                            if (aborted) break;
                        }
                    }

                    history.add(resultMessage);
                    emit(new AgentEvent.ToolExecutionEnd(request, resultMessage.text(), isError));
                }

                completedIterations++;
                emit(new AgentEvent.TurnEnd(turnIndex, aiMessage, executedCount));
                for (HarnessExtension ext : extensions) {
                    ext.onTurnEnd(completedIterations, List.copyOf(history), ctx);
                }
            }
        } catch (RuntimeException err) {
            threw = true;
            thrownMessage = err.getMessage() != null ? err.getMessage() : err.toString();
            throw err;
        } finally {
            emit(new AgentEvent.AgentEnd(history.size()));
            emit(new AgentEvent.AgentSettled(
                    aborted || threw,
                    aborted ? abortReason : thrownMessage,
                    aborted ? abortKind : (threw ? HarnessExtension.AbortKind.GUARDRAIL : null)
            ));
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
