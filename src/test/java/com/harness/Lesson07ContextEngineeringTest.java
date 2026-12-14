package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.ContextManager;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.chat.messages.UserMessage;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 07 课（Spring AI 2.0）：深度上下文工程 —— 防孤儿裁剪、大输出截断与摘要压缩
 */
@DisplayName("Lesson 07: Spring AI 深度上下文工程")
class Lesson07ContextEngineeringTest {

    static class StepTool {
        @Tool(name = "step", description = "执行第 n 步")
        public String step(@ToolParam(description = "步骤编号") int n) {
            return "step-" + n + "-done";
        }
    }

    static class GiantLogTool {
        @Tool(name = "fetch_server_log", description = "读取超长服务器日志")
        public String fetchServerLog() {
            return "HEADER_BOOT_OK\n" + "INFO normal line\n".repeat(400) + "FATAL_ROOT_CAUSE: OutOfMemoryError";
        }
    }

    @Test
    @DisplayName("7.1 trimAdvisor 防孤儿裁剪：保首条任务且绝不以孤立 ToolResponseMessage 开头")
    void orphanSafeSlidingWindowTrim() {
        List<List<Message>> observed = new ArrayList<>();
        FauxChatModel model = new FauxChatModel()
                .enqueue(p -> {
                    observed.add(nonSystem(p));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":1}"));
                })
                .enqueue(p -> {
                    observed.add(nonSystem(p));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":2}"));
                })
                .enqueue(p -> {
                    observed.add(nonSystem(p));
                    return FauxChatModel.textResponse("全部完成");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "原始任务目标：依次执行多步操作",
                List.of(ToolCallbacks.from(new StepTool())),
                AgentLoop.LoopOptions.builder().maxContextMessages(3).build()
        );

        List<Message> turn3 = observed.get(2);
        assertTrue(turn3.size() <= 3);
        assertInstanceOf(UserMessage.class, turn3.get(0));
        assertTrue(((UserMessage) turn3.get(0)).getText().contains("原始任务目标"));
        if (turn3.size() > 1) {
            assertFalse(turn3.get(1) instanceof ToolResponseMessage);
        }
        assertTrue(result.trace().stream().anyMatch(AgentLoop.LoopIteration::contextTrimmed));
    }

    @Test
    @DisplayName("7.2 truncateToolOutputInterceptor：超长工具输出头尾保留截断")
    void headTailToolOutputTruncation() {
        AtomicReference<String> seen = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("fetch_server_log", "{}"))
                .enqueue(p -> {
                    String text = p.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    seen.set(text);
                    return FauxChatModel.textResponse("根因是 OutOfMemoryError。");
                });

        AgentLoop.run(
                model,
                "分析日志",
                List.of(ToolCallbacks.from(new GiantLogTool())),
                AgentLoop.LoopOptions.builder().maxToolOutputChars(250).build()
        );

        assertTrue(seen.get().contains("HEADER_BOOT_OK"));
        assertTrue(seen.get().contains("FATAL_ROOT_CAUSE: OutOfMemoryError"));
        assertTrue(seen.get().contains("[truncated"));
    }

    @Test
    @DisplayName("7.3 compactionAdvisor：超阈值历史轮次自动交由 LLM 摘要压缩")
    void historyCompactionAdvisor() {
        AtomicBoolean compacted = new AtomicBoolean(false);
        AtomicReference<List<Message>> finalTurn = new AtomicReference<>(List.of());

        FauxChatModel summarizerModel = new FauxChatModel()
                .enqueueText("已完成 step-1 与 step-2 前期巡检。");
        CallAdvisor compaction = ContextManager.compactionAdvisor(
                4, 2, ContextManager.llmSummarizer(summarizerModel), () -> compacted.set(true)
        );

        FauxChatModel mainModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueue(p -> {
                    finalTurn.set(nonSystem(p));
                    return FauxChatModel.textResponse("基于摘要完成任务。");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                mainModel,
                "长流程多步巡检",
                List.of(ToolCallbacks.from(new StepTool())),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(20)
                        .advisors(List.of(compaction))
                        .build()
        );

        assertTrue(compacted.get());
        assertEquals(1, summarizerModel.callCount());
        boolean hasSummary = finalTurn.get().stream()
                .filter(UserMessage.class::isInstance)
                .map(m -> ((UserMessage) m).getText())
                .anyMatch(t -> t.contains("[Context Summary") && t.contains("已完成 step-1 与 step-2"));
        assertTrue(hasSummary);
        assertEquals("基于摘要完成任务。", result.answer());
    }

    @Test
    @DisplayName("7.4 回归测试（AUD-004）：多轮会话复用 AgentSession 时，trimAdvisor 必须保留当前任务而非旧任务")
    void trimPreservesCurrentTaskInMultiPromptSession() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("旧任务完成")
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueueText("当前任务完成");

        try (com.harness.agent.AgentSession session = com.harness.agent.AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new StepTool())))
                .maxContextMessages(4, null)
                .build()) {
            session.prompt("OLD-TASK-A");
            session.prompt("CURRENT-TASK-C");
        }

        var lastPrompt = model.recordedPrompts().get(model.recordedPrompts().size() - 1);
        List<String> users = nonSystem(lastPrompt).stream()
                .filter(UserMessage.class::isInstance)
                .map(m -> ((UserMessage) m).getText())
                .toList();
        assertTrue(users.stream().anyMatch(t -> t.contains("CURRENT-TASK-C")), "当前任务不能被裁掉");
        assertFalse(users.stream().anyMatch(t -> t.contains("OLD-TASK-A")), "过期旧任务应滑出窗口");
    }

    @Test
    @DisplayName("7.5 回归测试（AUD-005）：maxContextMessages=2 时向前回退保完整 ToolResponseMessage，绝不裁空")
    void trimRewindsBackwardWhenCutLandsOnToolResponse() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueText("已看到工具结果。");

        AgentLoop.run(
                model,
                "执行一步",
                List.of(ToolCallbacks.from(new StepTool())),
                AgentLoop.LoopOptions.builder().maxContextMessages(2).build()
        );

        List<Message> secondTurn = nonSystem(model.recordedPrompts().get(1));
        assertTrue(secondTurn.stream().anyMatch(ToolResponseMessage.class::isInstance),
                "切点落在 ToolResponseMessage 时必须向前回退保完整工具对");
    }

    @Test
    @DisplayName("7.6 回归测试（AUD-021）：LLM 摘要模型故障时自动降级到确定性摘要")
    void compactionFallsBackOnSummarizerFailure() {
        FauxChatModel brokenSummarizer = new FauxChatModel()
                .enqueueFailure(new RuntimeException("503 summarizer unavailable"));
        CallAdvisor compaction = ContextManager.compactionAdvisor(
                4, 2, ContextManager.llmSummarizer(brokenSummarizer), null
        );
        FauxChatModel mainModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueueText("降级摘要成功。");

        AgentLoop.LoopResult result = AgentLoop.run(
                mainModel,
                "测试摘要降级",
                List.of(ToolCallbacks.from(new StepTool())),
                AgentLoop.LoopOptions.builder().advisors(List.of(compaction)).build()
        );
        assertEquals("降级摘要成功。", result.answer());
        assertEquals(1, brokenSummarizer.callCount());
    }

    private static List<Message> nonSystem(org.springframework.ai.chat.prompt.Prompt p) {
        return p.getInstructions().stream().filter(m -> !(m instanceof SystemMessage)).toList();
    }
}
