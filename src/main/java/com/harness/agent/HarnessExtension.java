package com.harness.agent;

import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;

import java.util.List;

/**
 * v06 微内核生命周期扩展接口（HarnessExtension）。
 * 遵循“小内核 + 强扩展”设计思想，所有方法均提供空操作默认实现，按需覆写即可：
 *  - `onContext`       : 每次调用大模型前检查、裁剪或改写消息列表
 *  - `beforeToolCall`  : 权限门禁，在底层工具代码执行前拦截并拒绝危险调用
 *  - `afterToolResult` : 敏感信息脱敏、输出截断或响应副作用（如登录跳转）
 *  - `onTurnEnd`       : 每轮结束后检查状态并按需提前终止循环
 */
public interface HarnessExtension {

    enum AbortKind {
        GUARDRAIL,
        SUCCESS
    }

    interface SessionContext {
        int completedIterations();

        int consecutiveToolErrors();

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
