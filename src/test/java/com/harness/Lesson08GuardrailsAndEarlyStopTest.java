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
 * 第 08 课（Spring AI 2.0）：确定性可组合护栏（CallAdvisor 短路）与提前终止
 */
@DisplayName("Lesson 08: Spring AI 可组合护栏与提前终止")
class Lesson08GuardrailsAndEarlyStopTest {

    static class PollingTool {
        @Tool(name = "check_status", description = "检查任务状态")
        public String checkStatus() {
            return "still pending";
        }
    }

    static class FlakyUpstreamTool {
        @Tool(name = "call_upstream", description = "调用不稳定上游服务")
        public String callUpstream() {
            throw new RuntimeException("503 Service Unavailable");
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
    @DisplayName("8.1 maxIterations：CallAdvisor 在第 2 轮后短路，零多余 LLM 调用")
    void maxIterationsStopsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("永远不会走到这里");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "一直检查直到成功",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder().guardrails(Guardrail.maxIterations(2)).build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("iteration limit (2)"));
        assertEquals(2, result.iterations());
        assertEquals(2, model.callCount());
    }

    @Test
    @DisplayName("8.2 maxMessages：上下文消息超限时立刻熔断")
    void maxMessagesStopsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "开始",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder().guardrails(Guardrail.maxMessages(2)).build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("context too large"));
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("8.3 maxConsecutiveToolErrors：连续工具报错 2 次触发连错熔断器")
    void consecutiveToolErrorCircuitBreaker() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueToolCalls(toolCall("call_upstream", "{}"))
                .enqueueText("不应到达");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "调用上游接口",
                List.of(ToolCallbacks.from(new FlakyUpstreamTool())),
                AgentLoop.LoopOptions.builder().guardrails(Guardrail.maxConsecutiveToolErrors(2)).build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(result.answer().contains("consecutive tool errors"));
        assertEquals(2, model.callCount());
    }

    @Test
    @DisplayName("8.4 combine + stopAfterUpvote：点赞成功后立刻以 SUCCESS 提前终止")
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

    @Test
    @DisplayName("8.5 回归测试（AUD-008）：护栏短路返回的合成消息绝不写入 ChatMemory 污染后续对话")
    void syntheticGuardrailMessageDoesNotPolluteChatMemory() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("正常回答第二轮提问");

        try (com.harness.agent.AgentSession session = com.harness.agent.AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new PollingTool())))
                .guardrail(Guardrail.maxIterations(1))
                .build()) {
            session.prompt("第一轮会触发护栏");
            assertTrue(session.isAborted());
            assertNull(session.getLastAssistantText());

            boolean leakedSynthetic = session.messages().stream()
                    .anyMatch(m -> m.getText() != null && m.getText().contains("Guardrail: reached iteration limit"));
            assertFalse(leakedSynthetic, "护栏合成消息绝不能被写入 ChatMemory");
        }
    }

    @Test
    @DisplayName("8.6 回归测试（AUD-006 & AUD-007）：第 N 轮最终答案不被吞掉，且 maxMessages 在 Trim 之前生效")
    void finalAnswerPreservedAndMaxMessagesRunsBeforeTrim() {
        FauxChatModel answerModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("FINAL ANSWER 42");
        AgentLoop.LoopResult answerRes = AgentLoop.run(
                answerModel,
                "第 2 轮给答案",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder().guardrails(Guardrail.maxIterations(2)).build()
        );
        assertEquals(AgentLoop.StoppedBy.MODEL, answerRes.stoppedBy());
        assertEquals("FINAL ANSWER 42", answerRes.answer());

        FauxChatModel msgModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");
        AgentLoop.LoopResult msgRes = AgentLoop.run(
                msgModel,
                "超消息上限",
                List.of(ToolCallbacks.from(new PollingTool())),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(2)
                        .guardrails(Guardrail.maxMessages(4))
                        .build()
        );
        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, msgRes.stoppedBy());
        assertTrue(msgRes.answer().contains("context too large"));
    }
}
