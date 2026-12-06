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
 * 第 7 课：可组合护栏（Guardrail）与提前终止
 *
 * 把安全约束写成确定性的 Java 函数，通过 `Guardrail.asExtension(...)` 挂载到会话中：
 *   - `maxIterations(limit)`    ：防工具死循环，精准刹停且零多余 LLM 调用
 *   - `maxMessages(limit)`      ：防上下文爆炸
 *   - `stopAfterUpvote(getter)` ：目标完成即刻以 SUCCESS 退出，省掉多余推理轮次
 */
@DisplayName("Lesson 07: 可组合护栏与提前终止")
class Lesson07GuardrailsAndEarlyStopTest {

    static class PollingTool {
        @Tool(name = "check_status", value = "检查任务状态")
        public String checkStatus() {
            return "still pending";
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
    @DisplayName("7.1 maxIterations：模型死循环刷工具时在第 2 轮精准刹停，绝不发第 3 次请求")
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
    @DisplayName("7.2 maxMessages：上下文消息数超过上限时立即熔断")
    void maxMessagesStopsCleanly() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueToolCalls(toolCall("check_status", "{}"))
                .enqueueText("不应到达");

        // 1 user + 1 ai + 1 toolResult = 3 条消息，超过上限 2 -> 第 1 轮后立刻熔断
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
    @DisplayName("7.3 combine + stopAfterUpvote：点赞成功后立刻以 SUCCESS 提前终止")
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
}
