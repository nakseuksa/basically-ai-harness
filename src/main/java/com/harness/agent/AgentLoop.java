package com.harness.agent;

import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * v07 AgentLoop（内置 ContextManager 窗口裁剪与超大工具输出截断，并在 Trace 中标记 contextTrimmed）。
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

            public Builder extensions(List<HarnessExtension> extensions) {
                this.extensions = extensions != null ? List.copyOf(extensions) : List.of();
                return this;
            }

            public LoopOptions build() {
                return new LoopOptions(systemPrompt, maxContextMessages, maxToolOutputChars, extensions);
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
        int[] turnContextSize = {0};
        AtomicBoolean turnTrimmed = new AtomicBoolean(false);

        List<HarnessExtension> allExtensions = new ArrayList<>();
        if (options.extensions() != null) {
            allExtensions.addAll(options.extensions());
        }
        allExtensions.add(ContextManager.truncateToolOutputExtension(options.maxToolOutputChars()));
        allExtensions.add(ContextManager.trimExtension(
                options.maxContextMessages(),
                () -> turnTrimmed.set(true)
        ));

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
                        turnContextSize[0] = ts.contextSize();
                    }
                    case AgentEvent.ToolExecutionEnd end -> currentToolEvents.add(new ToolEvent(
                            end.request().name(),
                            end.request().arguments() != null ? end.request().arguments() : "{}",
                            end.result(),
                            end.isError()
                    ));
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
