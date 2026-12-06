package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.Guardrail;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 7 课：可组合护栏（Guardrail CallAdvisor 短路终止）
 *
 * GuardrailAdvisor 位于 Spring AI `ToolCallingAdvisor` 内层：
 * 护栏触发时直接短路 `CallAdvisorChain`，返回无工具调用的合成响应，
 * 让 `ToolCallingAdvisor` 立即退出循环，绝不产生多余 LLM 请求！
 */
@DisplayName("Lesson 07: Spring AI Guardrail CallAdvisor 与提前终止")
class Lesson07GuardrailsAndEarlyStopTest {

    static class PollingTool {
        @Tool(name = "check_status", description = "检查任务状态")
        public String checkStatus() {
            return "still pending";
        }
    }

    static class UpvoteTool {
        private final AtomicReference<Guardrail.UpvotedStory> target;

        UpvoteTool(AtomicReference<Guardrail.UpvotedStory> target) {
            this.target = target;
        }

        @Tool(name = "upvote", description = "给指定文章点赞")
        public String upvote(@ToolParam(description = "文章 ID") String id) {
            target.set(new Guardrail.UpvotedStory(id, "Spring AI Harness Guide", 1));
            return "Upvoted " + id;
        }
    }

    @Test
    @DisplayName("7.1 maxIterations：模型死循环刷工具时在第 2 轮精准短路，绝不发第 3 次请求")
    void maxIterationsShortCircuitsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("永远不会走到这里");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "一直检查直到成功",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.maxIterations(2))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("iteration limit (2)"));
        assertEquals(2, result.iterations());
        assertEquals(2, model.callCount());
    }

    @Test
    @DisplayName("7.2 maxMessages：上下文消息数超过上限时立即熔断")
    void maxMessagesShortCircuitsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "开始",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.maxMessages(2))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("context too large"));
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("7.3 combine + stopAfterUpvote：点赞成功后立刻以 SUCCESS 短路退出")
    void stopAfterUpvoteEarlySuccess() {
        AtomicReference<Guardrail.UpvotedStory> upvoted = new AtomicReference<>();

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("upvote", "{\"id\":\"999\"}"))
                .enqueueText("不应再发多余总结请求");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "给 999 点赞",
                List.of(ToolCallbacks.from(new UpvoteTool(upvoted))),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.combine(
                                Guardrail.stopAfterUpvote(upvoted::get),
                                Guardrail.maxIterations(10)
                        ))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertTrue(result.answer().contains("Spring AI Harness Guide"));
        assertEquals(1, model.callCount());
    }
}
