package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.agent.ContextManager;
import com.harness.agent.HarnessExtension;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.data.message.UserMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 07 课：深度上下文工程 —— 防孤儿裁剪、超长工具输出头尾截断与摘要压缩（Compaction）
 */
@DisplayName("Lesson 07: 深度上下文工程（裁剪 / 截断 / 摘要压缩）")
class Lesson07ContextEngineeringTest {

    static class StepTool {
        @Tool(name = "step", value = "执行第 n 步")
        public String step(@P("步骤编号") int n) {
            return "step-" + n + "-done";
        }
    }

    static class GiantLogTool {
        @Tool(name = "fetch_server_log", value = "读取超长服务器日志")
        public String fetchServerLog() {
            return "HEADER_BOOT_OK\n" + "INFO normal line\n".repeat(400) + "FATAL_ROOT_CAUSE: OutOfMemoryError";
        }
    }

    @Test
    @DisplayName("7.1 防孤儿裁剪：超出窗口后自动保留首条任务，且绝不以孤立 ToolExecutionResultMessage 开头")
    void orphanSafeSlidingWindowTrim() {
        List<List<ChatMessage>> observedWindows = new ArrayList<>();

        FauxChatModel model = new FauxChatModel()
                .enqueue(req -> {
                    observedWindows.add(nonSystem(req));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":1}"));
                })
                .enqueue(req -> {
                    observedWindows.add(nonSystem(req));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":2}"));
                })
                .enqueue(req -> {
                    observedWindows.add(nonSystem(req));
                    return FauxChatModel.textResponse("全部步骤完成");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "原始任务目标：依次执行多步操作",
                ToolDefinition.fromAnnotated(new StepTool()),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(3)
                        .build()
        );

        List<ChatMessage> turn3 = observedWindows.get(2);
        assertTrue(turn3.size() <= 3);
        // 首条用户原始任务永远被保留
        assertInstanceOf(UserMessage.class, turn3.get(0));
        assertTrue(((UserMessage) turn3.get(0)).singleText().contains("原始任务目标"));
        // 紧随首条任务之后的消息绝不可以是孤立的 ToolExecutionResultMessage
        if (turn3.size() > 1) {
            assertFalse(turn3.get(1) instanceof ToolExecutionResultMessage);
        }
        assertTrue(result.trace().stream().anyMatch(AgentLoop.LoopIteration::contextTrimmed));
    }

    @Test
    @DisplayName("7.2 超长工具输出头尾截断：保留开头引导信息与末尾报错根因，中间折叠标注省略字数")
    void headTailToolOutputTruncation() {
        AtomicReference<String> seenToolText = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("fetch_server_log", "{}"))
                .enqueue(req -> {
                    String text = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    seenToolText.set(text);
                    return FauxChatModel.textResponse("日志末尾显示致命错误是 OutOfMemoryError。");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "分析服务器日志故障原因",
                ToolDefinition.fromAnnotated(new GiantLogTool()),
                AgentLoop.LoopOptions.builder()
                        .maxToolOutputChars(250)
                        .build()
        );

        String captured = seenToolText.get();
        assertTrue(captured.contains("HEADER_BOOT_OK"));
        assertTrue(captured.contains("FATAL_ROOT_CAUSE: OutOfMemoryError"));
        assertTrue(captured.contains("[truncated"));
        assertTrue(captured.length() < 320);
        assertTrue(result.answer().contains("OutOfMemoryError"));
    }

    @Test
    @DisplayName("7.3 历史摘要压缩（Compaction）：超阈值后把早期步骤压缩为 [Context Summary]，支持 LLM 摘要器")
    void historyCompactionWithLlmSummarizer() {
        AtomicBoolean compacted = new AtomicBoolean(false);
        AtomicReference<List<ChatMessage>> finalTurnWindow = new AtomicReference<>(List.of());

        FauxChatModel summarizerModel = new FauxChatModel()
                .enqueueText("已完成 step-1 与 step-2 的前期检查。");

        HarnessExtension compaction = ContextManager.compactionExtension(
                4,
                2,
                ContextManager.llmSummarizer(summarizerModel),
                () -> compacted.set(true)
        );

        FauxChatModel mainModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueue(req -> {
                    finalTurnWindow.set(nonSystem(req));
                    return FauxChatModel.textResponse("基于摘要与最新结果，任务完成。");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                mainModel,
                "长流程多步巡检任务",
                ToolDefinition.fromAnnotated(new StepTool()),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(20)
                        .extensions(List.of(compaction))
                        .build()
        );

        assertTrue(compacted.get());
        assertEquals(1, summarizerModel.callCount());
        boolean hasSummaryMessage = finalTurnWindow.get().stream()
                .filter(UserMessage.class::isInstance)
                .map(m -> ((UserMessage) m).singleText())
                .anyMatch(t -> t.contains("[Context Summary") && t.contains("已完成 step-1 与 step-2"));
        assertTrue(hasSummaryMessage);
        assertEquals("基于摘要与最新结果，任务完成。", result.answer());
    }

    @Test
    @DisplayName("7.4 回归测试（AUD-004）：多轮会话复用 AgentSession 时，trim 必须保留当前任务而非旧任务")
    void trimPreservesCurrentTaskInMultiPromptSession() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("任务 A 已完成")
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueueText("任务 C 已完成");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new StepTool()))
                .extensions(List.of(ContextManager.trimExtension(4)))
                .build()) {
            session.prompt("OLD-TASK-A");
            session.prompt("CURRENT-TASK-C");
        }

        var lastReq = model.recordedRequests().get(model.recordedRequests().size() - 1);
        List<String> users = lastReq.messages().stream()
                .filter(UserMessage.class::isInstance)
                .map(m -> ((UserMessage) m).singleText())
                .toList();
        assertTrue(users.stream().anyMatch(t -> t.contains("CURRENT-TASK-C")), "当前任务不能被裁掉");
        assertFalse(users.stream().anyMatch(t -> t.contains("OLD-TASK-A")), "过期旧任务应被滑出窗口");
    }

    @Test
    @DisplayName("7.5 回归测试（AUD-005）：单轮并发多个工具调用超过窗口时，向前回退保完整工具对，绝不裁空")
    void trimRewindsBackwardForParallelToolCalls() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(
                        toolCall("step", "{\"n\":1}"),
                        toolCall("step", "{\"n\":2}"),
                        toolCall("step", "{\"n\":3}"),
                        toolCall("step", "{\"n\":4}")
                )
                .enqueueText("全部 4 个并行工具结果都看到了。");

        AgentLoop.run(
                model,
                "并行执行 4 步",
                ToolDefinition.fromAnnotated(new StepTool()),
                AgentLoop.LoopOptions.builder().maxContextMessages(4).build()
        );

        List<ChatMessage> secondTurn = nonSystem(model.recordedRequests().get(1));
        long toolResultCount = secondTurn.stream()
                .filter(ToolExecutionResultMessage.class::isInstance)
                .count();
        assertEquals(4, toolResultCount, "最新一轮的 4 个并行工具结果必须全部保留给模型");
    }

    @Test
    @DisplayName("7.6 回归测试（AUD-021）：LLM 摘要模型故障时自动降级到确定性摘要，且同区间摘要命中缓存")
    void compactionCachesAndFallsBackOnSummarizerFailure() {
        FauxChatModel brokenSummarizer = new FauxChatModel()
                .enqueueFailure(new RuntimeException("503 summarizer down"));

        HarnessExtension compaction = ContextManager.compactionExtension(
                4,
                2,
                ContextManager.llmSummarizer(brokenSummarizer)
        );

        FauxChatModel mainModel = new FauxChatModel()
                .enqueueToolCalls(toolCall("step", "{\"n\":1}"))
                .enqueueToolCalls(toolCall("step", "{\"n\":2}"))
                .enqueueText("降级摘要后依然顺利收尾。");

        AgentLoop.LoopResult result = AgentLoop.run(
                mainModel,
                "测试摘要容错",
                ToolDefinition.fromAnnotated(new StepTool()),
                AgentLoop.LoopOptions.builder().extensions(List.of(compaction)).build()
        );

        assertEquals("降级摘要后依然顺利收尾。", result.answer());
        assertEquals(1, brokenSummarizer.callCount());
        boolean sawFallbackSummary = nonSystem(mainModel.recordedRequests().get(2)).stream()
                .filter(UserMessage.class::isInstance)
                .map(m -> ((UserMessage) m).singleText())
                .anyMatch(t -> t.contains("[Context Summary") && t.contains("Tool[step]"));
        assertTrue(sawFallbackSummary);
    }

    private static List<ChatMessage> nonSystem(dev.langchain4j.model.chat.request.ChatRequest req) {
        return req.messages().stream()
                .filter(m -> !(m instanceof SystemMessage))
                .toList();
    }
}
