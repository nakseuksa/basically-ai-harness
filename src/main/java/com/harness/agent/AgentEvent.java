package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.model.output.FinishReason;

/**
 * Strongly-typed lifecycle event stream emitted by AgentSession.
 * Uses Java 21 sealed interfaces for exhaustive switch pattern matching.
 */
public sealed interface AgentEvent permits
        AgentEvent.AgentStart,
        AgentEvent.TurnStart,
        AgentEvent.AssistantResponse,
        AgentEvent.ToolExecutionStart,
        AgentEvent.ToolExecutionEnd,
        AgentEvent.TurnEnd,
        AgentEvent.AgentEnd,
        AgentEvent.AgentSettled {

    record AgentStart() implements AgentEvent {}

    record TurnStart(int turnIndex, int contextSize) implements AgentEvent {}

    record AssistantResponse(AiMessage message, FinishReason finishReason) implements AgentEvent {}

    record ToolExecutionStart(ToolExecutionRequest request) implements AgentEvent {}

    record ToolExecutionEnd(
            ToolExecutionRequest request,
            String result,
            boolean isError
    ) implements AgentEvent {}

    record TurnEnd(int turnIndex, AiMessage message, int toolCallCount) implements AgentEvent {}

    record AgentEnd(int totalMessages) implements AgentEvent {}

    record AgentSettled(boolean aborted, String abortReason, HarnessExtension.AbortKind abortKind)
            implements AgentEvent {}
}
