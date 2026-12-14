package com.harness;

import com.harness.agent.AgentEvent;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import com.harness.tools.DynamicApiToolFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.ArrayList;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 05 课（Spring AI 2.0）：密封事件流 AgentEvent 与内层 HarnessTraceAdvisor
 */
@DisplayName("Lesson 05: Spring AI 密封事件流与结构化 Trace")
class Lesson05EventsAndTracingTest {

    static class PriceTool {
        @Tool(name = "lookup_price", description = "查询商品价格")
        public String lookupPrice(@ToolParam(description = "SKU") String sku) {
            return sku + ": $99";
        }
    }

    @Test
    @DisplayName("5.1 观察 HarnessTraceAdvisor + ToolCallback 发出的完整生命周期事件顺序")
    void observeEventTimeline() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("lookup_price", "{\"sku\":\"SAI-001\"}"))
                .enqueueText("商品 SAI-001 价格为 $99。");

        List<String> timeline = new ArrayList<>();
        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new PriceTool())))
                .build()) {
            Runnable unsub = session.subscribe(event -> {
                switch (event) {
                    case AgentEvent.AgentStart ignored -> timeline.add("agent_start");
                    case AgentEvent.TurnStart ts -> timeline.add("turn_start:" + ts.turnIndex());
                    case AgentEvent.AssistantResponse ignored -> timeline.add("assistant_response");
                    case AgentEvent.ToolExecutionStart start -> timeline.add("tool_start:" + start.toolName());
                    case AgentEvent.ToolExecutionEnd end ->
                            timeline.add("tool_end:" + end.toolName() + ":" + (end.isError() ? "err" : "ok"));
                    case AgentEvent.TurnEnd te -> timeline.add("turn_end:" + te.turnIndex());
                    case AgentEvent.AgentEnd ignored -> timeline.add("agent_end");
                    case AgentEvent.AgentSettled ignored -> timeline.add("agent_settled");
                }
            });
            try {
                session.prompt("SAI-001 多少钱？");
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
    @DisplayName("5.2 AgentLoop 自动归档每轮结构化 Trace（含工具报错与自愈记录）")
    void structuredTraceRecordsErrorsAndRecovery() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":2}"))
                .enqueueText("结果是 5.0");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "计算 10 / 2",
                List.of(ToolCallbacks.from(new DynamicApiToolFactory.CalculatorTool()))
        );

        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        assertEquals(3, result.iterations());
        assertTrue(result.trace().get(0).toolEvents().get(0).isError());
        assertFalse(result.trace().get(1).toolEvents().get(0).isError());
        assertEquals("answer", result.trace().get(2).outcome());
    }
}
