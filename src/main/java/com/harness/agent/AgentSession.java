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
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v03 有状态 AgentSession（加入工具白名单与核心 ReAct 工具循环；单会话非线程安全）：
 *  - 显式传入 tools(...)，只向模型暴露白名单内的 ToolSpecification
 *  - while 循环：发请求 -> 若模型要求调工具 -> 执行并回传 ToolExecutionResultMessage -> 再次请求模型
 */
public final class AgentSession implements AutoCloseable {
    private final String sessionId = UUID.randomUUID().toString();
    private final ChatModel model;
    private final String systemPrompt;
    private final Map<String, ToolDefinition> toolsByName;
    private final List<ToolSpecification> toolSpecifications;
    private final List<ChatMessage> history = new ArrayList<>();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private int promptStartIndex = 0;
    private boolean disposed = false;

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

    /**
     * 发送用户消息并驱动工具调用闭环，直到模型不再请求工具而直接输出最终回答。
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

            while (true) {
                List<ChatMessage> wireMessages = new ArrayList<>(history.size() + 1);
                if (!systemPrompt.isBlank()) {
                    wireMessages.add(SystemMessage.from(systemPrompt));
                }
                wireMessages.addAll(history);

                ChatRequest.Builder requestBuilder = ChatRequest.builder().messages(wireMessages);
                if (!toolSpecifications.isEmpty()) {
                    requestBuilder.toolSpecifications(toolSpecifications);
                }

                ChatResponse response = model.chat(requestBuilder.build());
                AiMessage aiMessage = response.aiMessage();
                history.add(aiMessage);

                // 模型没有发出工具调用请求 -> 说明已得出最终回答，跳出循环
                if (!aiMessage.hasToolExecutionRequests()) {
                    break;
                }

                // 依次执行模型请求的每一个工具（支持单轮多个 ToolExecutionRequest，并严格按 id 回传对应结果）
                for (ToolExecutionRequest request : aiMessage.toolExecutionRequests()) {
                    ToolDefinition tool = toolsByName.get(request.name());
                    String resultText;
                    if (tool == null) {
                        resultText = "Error: Unknown tool \"" + request.name() + "\". Available tools: "
                                + toolsByName.keySet();
                    } else {
                        try {
                            String executed = tool.executor().execute(request, sessionId);
                            resultText = executed != null ? executed : "";
                        } catch (Exception err) {
                            Throwable root = unwrap(err);
                            resultText = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                        }
                    }
                    history.add(ToolExecutionResultMessage.from(request, resultText));
                }
            }
        } finally {
            inFlight.set(false);
        }
    }

    @Override
    public void close() {
        disposed = true;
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
