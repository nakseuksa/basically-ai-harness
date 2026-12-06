package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;

import java.util.List;

/**
 * Lifecycle extension interface for the Java Agent Harness (modeled after Pi's ExtensionAPI).
 * Implement only the hooks you need — all methods have no-op defaults:
 *  - `onContext`       : inspect or trim messages right before each LLM call
 *  - `beforeToolCall`  : permission gate that can block a tool call before execution
 *  - `afterToolResult` : redact sensitive data or react to side effects (e.g. login redirects)
 *  - `onTurnEnd`       : inspect completed turn state and optionally abort the loop early
 */
public interface HarnessExtension {

    enum AbortKind {
        GUARDRAIL,
        SUCCESS
    }

    interface SessionContext {
        int completedIterations();

        List<ChatMessage> messages();

        boolean isAborted();

        void abort(String reason, AbortKind kind);

        default void abort(String reason) {
            abort(reason, AbortKind.GUARDRAIL);
        }
    }

    sealed interface ToolCallDecision permits ToolCallDecision.Allow, ToolCallDecision.Block {
        record Allow() implements ToolCallDecision {}

        record Block(String reason) implements ToolCallDecision {}

        static ToolCallDecision allow() {
            return new Allow();
        }

        static ToolCallDecision block(String reason) {
            return new Block(reason);
        }
    }

    default List<ChatMessage> onContext(List<ChatMessage> messages, SessionContext ctx) {
        return messages;
    }

    default ToolCallDecision beforeToolCall(ToolExecutionRequest request, SessionContext ctx) {
        return ToolCallDecision.allow();
    }

    default ToolExecutionResultMessage afterToolResult(
            ToolExecutionRequest request,
            ToolExecutionResultMessage result,
            SessionContext ctx
    ) {
        return result;
    }

    default void onTurnEnd(int completedIterations, List<ChatMessage> messages, SessionContext ctx) {}
}
