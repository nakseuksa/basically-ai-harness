package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

/**
 * PART 5: Agent loop runner.
 * Wraps AgentSession with context trimming, guardrails, optional post-tool hooks,
 * and event-stream tracing into a structured LoopResult.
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
            Guardrail guardrails,
            Supplier<ToolEvent> afterToolExecution,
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
            private Guardrail guardrails = Guardrail.defaultGuardrails();
            private Supplier<ToolEvent> afterToolExecution;
            private List<HarnessExtension> extensions = List.of();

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

            public Builder extensions(List<HarnessExtension> extensions) {
                this.extensions = extensions != null ? List.copyOf(extensions) : List.of();
                return this;
            }

            public LoopOptions build() {
                return new LoopOptions(
                        systemPrompt,
                        maxContextMessages,
                        guardrails,
                        afterToolExecution,
                        extensions
                );
            }
        }
    }

    private AgentLoop() {}

    public static LoopResult run(
            ChatModel model,
            String task,
            List<ToolDefinition> tools
    ) {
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

        List<HarnessExtension> extensions = new ArrayList<>();
        extensions.add(ContextManager.trimExtension(
                options.maxContextMessages(),
                () -> turnTrimmed.set(true)
        ));
        extensions.add(Guardrail.asExtension(
                options.guardrails() != null ? options.guardrails() : Guardrail.defaultGuardrails()
        ));

        if (options.afterToolExecution() != null) {
            Supplier<ToolEvent> afterTool = options.afterToolExecution();
            extensions.add(new HarnessExtension() {
                @Override
                public ToolExecutionResultMessage afterToolResult(
                        ToolExecutionRequest request,
                        ToolExecutionResultMessage result,
                        SessionContext ctx
                ) {
                    ToolEvent extra = afterTool.get();
                    if (extra == null) {
                        return result;
                    }
                    currentToolEvents.add(extra);
                    String combined = result.text() + "\n[" + extra.tool() + "] " + extra.result();
                    return ToolExecutionResultMessage.from(request, combined);
                }
            });
        }

        if (options.extensions() != null) {
            extensions.addAll(options.extensions());
        }

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .systemPrompt(options.systemPrompt())
                .tools(tools)
                .extensions(extensions)
                .build()) {

            Runnable unsubscribe = session.subscribe(event -> {
                switch (event) {
                    case AgentEvent.TurnStart ts -> {
                        currentToolEvents.clear();
                        turnContextSize[0] = ts.contextSize();
                        System.out.printf("[iter %d] calling model... ", ts.turnIndex());
                    }
                    case AgentEvent.AssistantResponse ar -> {
                        String reason = ar.finishReason() != null
                                ? ar.finishReason().name().toLowerCase()
                                : (ar.message().hasToolExecutionRequests() ? "tool_execution" : "stop");
                        System.out.println(reason);
                    }
                    case AgentEvent.ToolExecutionStart start -> System.out.printf(
                            "           → %s(%s) ... ",
                            start.request().name(),
                            start.request().arguments() != null ? start.request().arguments() : "{}"
                    );
                    case AgentEvent.ToolExecutionEnd end -> {
                        System.out.println(end.isError() ? "error" : "done");
                        currentToolEvents.add(new ToolEvent(
                                end.request().name(),
                                end.request().arguments() != null ? end.request().arguments() : "{}",
                                end.result()
                        ));
                    }
                    case AgentEvent.TurnEnd te -> {
                        trace.add(new LoopIteration(
                                trace.size() + 1,
                                currentToolEvents.isEmpty() ? "answer" : "tool_calls",
                                List.copyOf(currentToolEvents),
                                turnContextSize[0],
                                turnTrimmed.getAndSet(false)
                        ));
                    }
                    case AgentEvent.AgentStart ignored -> {}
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
