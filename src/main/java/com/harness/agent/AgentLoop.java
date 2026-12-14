package com.harness.agent;

import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;

/**
 * v05 AgentLoop：订阅 AgentSession 发出的强类型事件流，
 * 将一次完整的智能体执行自动归档为结构化 Trace（LoopResult）。
 */
public final class AgentLoop {

    public enum StoppedBy {
        MODEL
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
            int contextSize
    ) {}

    public record LoopResult(
            String answer,
            int iterations,
            List<LoopIteration> trace,
            StoppedBy stoppedBy
    ) {}

    public record LoopOptions(String systemPrompt) {
        public static Builder builder() {
            return new Builder();
        }

        public static LoopOptions defaults() {
            return builder().build();
        }

        public static final class Builder {
            private String systemPrompt = ContextManager.SYSTEM_PROMPT;

            public Builder systemPrompt(String systemPrompt) {
                this.systemPrompt = systemPrompt;
                return this;
            }

            public LoopOptions build() {
                return new LoopOptions(systemPrompt);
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

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .systemPrompt(options.systemPrompt())
                .tools(tools)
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
                            turnContextSize[0]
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
