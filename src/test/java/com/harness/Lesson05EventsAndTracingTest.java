package com.harness;

import com.harness.agent.AgentEvent;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import com.harness.tools.DynamicApiToolFactory;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 05 课：可观测性 —— 密封事件流（AgentEvent）与结构化 Trace（AgentLoop）
 */
@DisplayName("Lesson 05: 密封事件流与结构化 Trace")
class Lesson05EventsAndTracingTest {

    static class PriceTool {
        @Tool(name = "lookup_price", value = "查询商品价格")
        public String lookupPrice(@P("SKU 编号") String sku) {
            return sku + ": $99";
        }
    }

    @Test
    @DisplayName("5.1 监听 AgentSession.subscribe() 发出的完整生命周期事件顺序")
    void observeEventTimeline() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("lookup_price", "{\"sku\":\"LC4J-001\"}"))
                .enqueueText("商品 LC4J-001 的价格是 $99。");

        List<String> timeline = new ArrayList<>();

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new PriceTool()))
                .build()) {
            Runnable unsub = session.subscribe(event -> {
                switch (event) {
                    case AgentEvent.AgentStart ignored -> timeline.add("agent_start");
                    case AgentEvent.TurnStart ts -> timeline.add("turn_start:" + ts.turnIndex());
                    case AgentEvent.AssistantResponse ignored -> timeline.add("assistant_response");
                    case AgentEvent.ToolExecutionStart start ->
                            timeline.add("tool_start:" + start.request().name());
                    case AgentEvent.ToolExecutionEnd end ->
                            timeline.add("tool_end:" + end.request().name() + ":" + (end.isError() ? "err" : "ok"));
                    case AgentEvent.TurnEnd te -> timeline.add("turn_end:" + te.turnIndex());
                    case AgentEvent.AgentEnd ignored -> timeline.add("agent_end");
                    case AgentEvent.AgentSettled ignored -> timeline.add("agent_settled");
                }
            });
            try {
                session.prompt("LC4J-001 多少钱？");
            } finally {
                unsub.run();
            }
        }

        assertEquals(List.of(
                "agent_start",
                "turn_start:1",
                "assistant_response",
                "tool_start:lookup_price",
                "tool_end:lookup_price:ok",
                "turn_end:1",
                "turn_start:2",
                "assistant_response",
                "turn_end:2",
                "agent_end",
                "agent_settled"
        ), timeline);
    }

    @Test
    @DisplayName("5.2 AgentLoop 结构化 Trace：自动记录每轮上下文大小与工具成败状态（含错误自愈轨迹）")
    void structuredTraceRecordsErrorsAndRecovery() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":2}"))
                .enqueueText("结果是 5.0");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "计算 10 / 2",
                ToolDefinition.fromAnnotated(new DynamicApiToolFactory.CalculatorTool())
        );

        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        assertEquals(3, result.iterations());
        assertEquals("结果是 5.0", result.answer());

        // 第 1 轮：报错被完整记录在 Trace 的 isError=true 中
        assertEquals("tool_calls", result.trace().get(0).outcome());
        assertTrue(result.trace().get(0).toolEvents().get(0).isError());
        assertTrue(result.trace().get(0).toolEvents().get(0).result().contains("除数不能为 0"));

        // 第 2 轮：自愈成功 isError=false
        assertFalse(result.trace().get(1).toolEvents().get(0).isError());
        assertEquals("5.0", result.trace().get(1).toolEvents().get(0).result());

        // 第 3 轮：直接回答
        assertEquals("answer", result.trace().get(2).outcome());
        assertTrue(result.trace().get(2).toolEvents().isEmpty());
    }

    static class LogReaderTool {
        @dev.langchain4j.agent.tool.Tool(name = "read_log", value = "读取日志行")
        public String readLog() {
            return "Error: 0 critical failures found";
        }
    }

    @Test
    @DisplayName("5.3 回归测试：模型抛异常时生命周期依然通过 finally 发出 AgentEnd 与 AgentSettled")
    void lifecycleCompletesOnModelException() {
        FauxChatModel model = new FauxChatModel().enqueueFailure(new RuntimeException("HTTP 429 rate limit"));
        List<String> events = new ArrayList<>();

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.subscribe(ev -> events.add(ev.getClass().getSimpleName()));
            assertThrows(RuntimeException.class, () -> session.prompt("触发限流"));
        }

        assertEquals(List.of("AgentStart", "TurnStart", "AgentEnd", "AgentSettled"), events);
    }

    @Test
    @DisplayName("5.4 回归测试：正常工具返回值以 'Error:' 开头时不应被误判为 isError=true")
    void benignErrorPrefixNotMisclassifiedAsError() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("read_log", "{}"))
                .enqueueText("日志正常，无致命错误。");

        AgentLoop.LoopResult result = AgentLoop.run(model, "查日志", ToolDefinition.fromAnnotated(new LogReaderTool()));
        assertFalse(result.trace().get(0).toolEvents().get(0).isError());
    }
}
