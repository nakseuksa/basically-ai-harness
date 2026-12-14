package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

/**
 * v08 AgentLoop（组装完整的上下文治理、确定性护栏、工具后置钩子与结构化 Trace）。
 */
public final class AgentLoop {

    public enum StoppedBy {
        MODEL,
        GUARDRAIL,
        SUCCESS
    }

    public record ToolEvent(String tool, String arguments, String result, boolean isError) {
        public ToolEvent(String tool, String arguments, String result) {
            this(tool, arguments, result, false);
        }
    }

    public record LoopIteration(
            int index,
            String outcome, // "tool_calls" or "answer"
            List<ToolEvent> toolEvents,
            int contextSize,
            boolean contextTrimmed
    ) {}

    public record LoopResult(
            String answer,
            int iterations,
            List<LoopIteration> trace,
            StoppedBy stoppedBy
    ) {}

    public record LoopOptions(
            String systemPrompt,
            int maxContextMessages,
            int maxToolOutputChars,
            Guardrail guardrails,
            java.util.function.Function<String, ToolEvent> afterToolExecution,
            List<HarnessExtension> extensions
    ) {
        public static Builder builder() {
            return new Builder();
        }

        public static LoopOptions defaults() {
            return builder().build();
        }

        public static final class Builder {
            private String systemPrompt = ContextManager.SYSTEM_PROMPT;
            private int maxContextMessages = ContextManager.MAX_CONTEXT_MESSAGES;
            private int maxToolOutputChars = ContextManager.DEFAULT_MAX_TOOL_OUTPUT_CHARS;
            private Guardrail guardrails = Guardrail.defaultGuardrails();
            private java.util.function.Function<String, ToolEvent> afterToolExecution;
            private List<HarnessExtension> extensions = List.of();

            public Builder systemPrompt(String systemPrompt) {
                this.systemPrompt = systemPrompt;
                return this;
            }

            public Builder maxContextMessages(int maxContextMessages) {
                this.maxContextMessages = maxContextMessages;
                return this;
            }

            public Builder maxToolOutputChars(int maxToolOutputChars) {
                this.maxToolOutputChars = maxToolOutputChars;
                return this;
            }

            public Builder guardrails(Guardrail guardrails) {
                this.guardrails = guardrails;
                return this;
            }

            public Builder afterToolExecution(Supplier<ToolEvent> afterToolExecution) {
                this.afterToolExecution = afterToolExecution != null ? toolName -> afterToolExecution.get() : null;
                return this;
            }

            public Builder afterToolExecution(java.util.function.Function<String, ToolEvent> afterToolExecution) {
                this.afterToolExecution = afterToolExecution;
                return this;
            }

            public Builder extensions(List<HarnessExtension> extensions) {
                this.extensions = extensions != null ? List.copyOf(extensions) : List.of();
                return this;
            }

            public LoopOptions build() {
                return new LoopOptions(
                        systemPrompt,
                        maxContextMessages,
                        maxToolOutputChars,
                        guardrails,
                        afterToolExecution,
                        extensions
                );
            }
        }
    }

    private AgentLoop() {}

    public static LoopResult run(ChatModel model, String task, List<ToolDefinition> tools) {
        return run(model, task, tools, LoopOptions.defaults());
    }

    public static LoopResult run(
            ChatModel model,
            String task,
            List<ToolDefinition> tools,
            LoopOptions options
    ) {
        List<LoopIteration> trace = new ArrayList<>();
        List<ToolEvent> currentToolEvents = new ArrayList<>();
        List<ToolEvent> pendingExtraEvents = new ArrayList<>();
        int[] turnContextSize = {0};
        AtomicBoolean turnTrimmed = new AtomicBoolean(false);

        // 统一三栈管线顺序：用户扩展（权限/脱敏/摘要压缩）-> 护栏检查 -> 输出截断 -> 兜底滑动裁剪 -> 后置副作用钩子
        List<HarnessExtension> allExtensions = new ArrayList<>();
        if (options.extensions() != null) {
            allExtensions.addAll(options.extensions());
        }
        allExtensions.add(Guardrail.asExtension(
                options.guardrails() != null ? options.guardrails() : Guardrail.defaultGuardrails()
        ));
        allExtensions.add(ContextManager.truncateToolOutputExtension(options.maxToolOutputChars()));
        allExtensions.add(ContextManager.trimExtension(
                options.maxContextMessages(),
                () -> turnTrimmed.set(true)
        ));

        if (options.afterToolExecution() != null) {
            java.util.function.Function<String, ToolEvent> afterTool = options.afterToolExecution();
            allExtensions.add(new HarnessExtension() {
                @Override
                public ToolExecutionResultMessage afterToolResult(
                        ToolExecutionRequest request,
                        ToolExecutionResultMessage result,
                        SessionContext ctx
                ) {
                    String text = result != null && result.text() != null ? result.text() : "";
                    if (text.startsWith("Blocked: ") || text.startsWith("Aborted: ")) {
                        return result;
                    }
                    ToolEvent extra = afterTool.apply(request.name());
                    if (extra == null) {
                        return result;
                    }
                    pendingExtraEvents.add(extra);
                    String combined = text + "\n[" + extra.tool() + "] " + extra.result();
                    return ToolExecutionResultMessage.from(request, combined);
                }
            });
        }

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .systemPrompt(options.systemPrompt())
                .tools(tools)
                .extensions(allExtensions)
                .build()) {

            Runnable unsubscribe = session.subscribe(event -> {
                switch (event) {
                    case AgentEvent.TurnStart ts -> {
                        currentToolEvents.clear();
                        pendingExtraEvents.clear();
                        turnContextSize[0] = ts.contextSize();
                    }
                    case AgentEvent.ToolExecutionEnd end -> {
                        currentToolEvents.add(new ToolEvent(
                                end.request().name(),
                                end.request().arguments() != null ? end.request().arguments() : "{}",
                                end.result(),
                                end.isError()
                        ));
                        if (!pendingExtraEvents.isEmpty()) {
                            currentToolEvents.addAll(pendingExtraEvents);
                            pendingExtraEvents.clear();
                        }
                    }
                    case AgentEvent.TurnEnd te -> trace.add(new LoopIteration(
                            trace.size() + 1,
                            currentToolEvents.isEmpty() ? "answer" : "tool_calls",
                            List.copyOf(currentToolEvents),
                            turnContextSize[0],
                            turnTrimmed.getAndSet(false)
                    ));
                    case AgentEvent.AgentStart ignored -> {}
                    case AgentEvent.AssistantResponse ignored -> {}
                    case AgentEvent.ToolExecutionStart ignored -> {}
                    case AgentEvent.AgentEnd ignored -> {}
                    case AgentEvent.AgentSettled ignored -> {}
                }
            });

            try {
                session.prompt(task);

                if (session.isAborted()) {
                    StoppedBy stoppedBy = session.getAbortKind() == HarnessExtension.AbortKind.SUCCESS
                            ? StoppedBy.SUCCESS
                            : StoppedBy.GUARDRAIL;
                    return new LoopResult(
                            session.getAbortReason() != null ? session.getAbortReason() : "(aborted)",
                            trace.size(),
                            List.copyOf(trace),
                            stoppedBy
                    );
                }

                String answer = session.getLastAssistantText();
                return new LoopResult(
                        answer != null ? answer : "(no response)",
                        trace.size(),
                        List.copyOf(trace),
                        StoppedBy.MODEL
                );
            } finally {
                unsubscribe.run();
            }
        }
    }
}
