package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.Guardrail;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 08 课：确定性可组合护栏（Guardrail）与目标达成提前终止
 */
@DisplayName("Lesson 08: 可组合护栏与提前终止")
class Lesson08GuardrailsAndEarlyStopTest {

    static class PollingTool {
        @Tool(name = "check_status", value = "检查任务状态")
        public String checkStatus() {
            return "still pending";
        }
    }

    static class FlakyUpstreamTool {
        @Tool(name = "call_upstream", value = "调用外部不稳定服务")
        public String callUpstream() {
            throw new RuntimeException("503 Service Unavailable");
        }
    }

    static class UpvoteTool {
        private final AtomicReference<Guardrail.UpvotedStory> target;

        UpvoteTool(AtomicReference<Guardrail.UpvotedStory> target) {
            this.target = target;
        }

        @Tool(name = "upvote", value = "给指定文章点赞")
        public String upvote(@P("文章 ID") String id) {
            target.set(new Guardrail.UpvotedStory(id, "Java Harness Guide", 1));
            return "Upvoted " + id;
        }
    }

    @Test
    @DisplayName("8.1 maxIterations：模型死循环刷工具时在第 2 轮精准刹停，绝不发第 3 次请求")
    void maxIterationsStopsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("永远不会走到这里");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "一直检查直到成功",
                ToolDefinition.fromAnnotated(new PollingTool()),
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
    @DisplayName("8.2 maxMessages：上下文消息数超限时立即熔断")
    void maxMessagesStopsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "开始",
                ToolDefinition.fromAnnotated(new PollingTool()),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.maxMessages(2))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("context too large"));
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("8.3 maxConsecutiveToolErrors：外部依赖连续报错 2 次即触发连错熔断器")
    void consecutiveToolErrorCircuitBreaker() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "调用上游接口",
                ToolDefinition.fromAnnotated(new FlakyUpstreamTool()),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.maxConsecutiveToolErrors(2))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("consecutive tool errors"));
        assertEquals(2, model.callCount());
    }

    @Test
    @DisplayName("8.4 combine + stopAfterUpvote：业务目标完成后立刻以 SUCCESS 提前终止，省掉多余推理轮次")
    void stopAfterUpvoteEarlySuccess() {
        AtomicReference<Guardrail.UpvotedStory> upvoted = new AtomicReference<>();

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("upvote", "{\"id\":\"999\"}"))
                .enqueueText("不应再发多余的总结请求");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "给 999 点赞",
                ToolDefinition.fromAnnotated(new UpvoteTool(upvoted)),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.combine(
                                Guardrail.stopAfterUpvote(upvoted::get),
                                Guardrail.maxIterations(10)
                        ))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertTrue(result.answer().contains("Java Harness Guide"));
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("8.5 回归测试（AUD-006）：第 N 轮恰为最终文本回答时，绝不能被 maxIterations(N) 吞掉正确答案")
    void finalAnswerOnIterationLimitTurnIsPreserved() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("FINAL ANSWER 42");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "检查并在第 2 轮作答",
                ToolDefinition.fromAnnotated(new PollingTool()),
                AgentLoop.LoopOptions.builder()
                        .guardrails(Guardrail.maxIterations(2))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        assertEquals("FINAL ANSWER 42", result.answer());
        assertEquals(2, result.iterations());
    }

    @Test
    @DisplayName("8.6 回归测试（AUD-007）：护栏运行在 Trim 之前，即使 maxContextMessages < maxMessages 仍能精准熔断")
    void maxMessagesTripsEvenWhenTrimWindowIsSmaller() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "持续查询",
                ToolDefinition.fromAnnotated(new PollingTool()),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(2)
                        .guardrails(Guardrail.maxMessages(4))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("context too large"));
        assertEquals(2, model.callCount());
    }
}
