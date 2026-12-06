package com.harness.agent;

import org.springframework.ai.chat.messages.AssistantMessage;

/**
 * Strongly-typed lifecycle event stream emitted by AgentSession.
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

    record AssistantResponse(AssistantMessage message, String finishReason) implements AgentEvent {}

    record ToolExecutionStart(String toolName, String arguments) implements AgentEvent {}

    record ToolExecutionEnd(String toolName, String arguments, String result, boolean isError)
            implements AgentEvent {}

    record TurnEnd(int turnIndex, AssistantMessage message, int toolCallCount) implements AgentEvent {}

    record AgentEnd() implements AgentEvent {}

    record AgentSettled(boolean aborted, String abortReason, Guardrail.AbortKind abortKind)
            implements AgentEvent {}
}
