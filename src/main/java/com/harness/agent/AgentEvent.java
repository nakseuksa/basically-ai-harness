package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.AiMessage;
import dev.langchain4j.model.output.FinishReason;

/**
 * v05 强类型生命周期事件流（Java 21 sealed interface）。
 * 订阅方可使用 Java 21 穷尽 switch 模式匹配，编译器保证不遗漏任何事件分支。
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
