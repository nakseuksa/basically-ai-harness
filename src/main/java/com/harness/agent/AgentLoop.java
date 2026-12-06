package com.harness.agent;

import org.springframework.ai.chat.client.advisor.api.Advisor;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.tool.ToolCallback;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

/**
 * PART 5: Agent loop runner powered by Spring AI `ChatClient` + `ToolCallingAdvisor`.
 */
public final class AgentLoop {

    public enum StoppedBy {
        MODEL,
        GUARDRAIL,
        SUCCESS
    }

    public record ToolEvent(String tool, String arguments, String result) {}

    public record LoopIteration(
            int index,
            String outcome,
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
            Guardrail guardrails,
            Supplier<ToolEvent> afterToolExecution,
            List<ToolInterceptor> toolInterceptors,
            List<Advisor> advisors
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
            private Guardrail guardrails = Guardrail.defaultGuardrails();
            private Supplier<ToolEvent> afterToolExecution;
            private List<ToolInterceptor> toolInterceptors = List.of();
            private List<Advisor> advisors = List.of();

            public Builder systemPrompt(String systemPrompt) {
                this.systemPrompt = systemPrompt;
                return this;
            }

            public Builder maxContextMessages(int maxContextMessages) {
                this.maxContextMessages = maxContextMessages;
                return this;
            }

            public Builder guardrails(Guardrail guardrails) {
                this.guardrails = guardrails;
                return this;
            }

            public Builder afterToolExecution(Supplier<ToolEvent> afterToolExecution) {
                this.afterToolExecution = afterToolExecution;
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

            public LoopOptions build() {
                return new LoopOptions(
                        systemPrompt,
                        maxContextMessages,
                        guardrails,
                        afterToolExecution,
                        toolInterceptors,
                        advisors
                );
            }
        }
    }

    private AgentLoop() {}

    public static LoopResult run(
            ChatModel model,
            String task,
            List<ToolCallback> tools
    ) {
        return run(model, task, tools, LoopOptions.defaults());
    }

    public static LoopResult run(
            ChatModel model,
            String task,
            List<ToolCallback> tools,
            LoopOptions options
    ) {
        List<LoopIteration> trace = new ArrayList<>();
        List<ToolEvent> currentToolEvents = new ArrayList<>();
        int[] turnContextSize = {0};
        AtomicBoolean turnTrimmed = new AtomicBoolean(false);

        List<ToolInterceptor> interceptors = new ArrayList<>();
        if (options.toolInterceptors() != null) {
            interceptors.addAll(options.toolInterceptors());
        }
        if (options.afterToolExecution() != null) {
            Supplier<ToolEvent> afterTool = options.afterToolExecution();
            interceptors.add(new ToolInterceptor() {
                @Override
                public String afterToolResult(String toolName, String arguments, String result) {
                    ToolEvent extra = afterTool.get();
                    if (extra == null) {
                        return result;
                    }
                    currentToolEvents.add(extra);
                    return result + "\n[" + extra.tool() + "] " + extra.result();
                }
            });
        }

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .systemPrompt(options.systemPrompt())
                .tools(tools)
                .toolInterceptors(interceptors)
                .advisors(options.advisors())
                .guardrail(options.guardrails() != null ? options.guardrails() : Guardrail.defaultGuardrails())
                .maxContextMessages(options.maxContextMessages(), () -> turnTrimmed.set(true))
                .build()) {

            Runnable unsubscribe = session.subscribe(event -> {
                switch (event) {
                    case AgentEvent.TurnStart ts -> {
                        currentToolEvents.clear();
                        turnContextSize[0] = ts.contextSize();
                        System.out.printf("[iter %d] calling model... ", ts.turnIndex());
                    }
                    case AgentEvent.AssistantResponse ar -> System.out.println(ar.finishReason());
                    case AgentEvent.ToolExecutionStart start -> System.out.printf(
                            "           → %s(%s) ... ",
                            start.toolName(),
                            start.arguments()
                    );
                    case AgentEvent.ToolExecutionEnd end -> {
                        System.out.println(end.isError() ? "error" : "done");
                        currentToolEvents.add(new ToolEvent(
                                end.toolName(),
                                end.arguments(),
                                end.result()
                        ));
                    }
                    case AgentEvent.TurnEnd te -> trace.add(new LoopIteration(
                            trace.size() + 1,
                            currentToolEvents.isEmpty() ? "answer" : "tool_calls",
                            List.copyOf(currentToolEvents),
                            turnContextSize[0],
                            turnTrimmed.getAndSet(false)
                    ));
                    case AgentEvent.AgentStart ignored -> {}
                    case AgentEvent.AgentEnd ignored -> {}
                    case AgentEvent.AgentSettled ignored -> {}
                }
            });

            try {
                session.prompt(task);

                if (session.isAborted()) {
                    StoppedBy stoppedBy = session.getAbortKind() == Guardrail.AbortKind.SUCCESS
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
