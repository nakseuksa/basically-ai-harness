package com.harness;

import com.harness.agent.AgentEvent;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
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
 * 第 5 课：可观测性与事件流（Trace CallAdvisor + sealed AgentEvent）
 */
@DisplayName("Lesson 05: Spring AI Trace CallAdvisor 与事件流")
class Lesson05EventsAndTracingTest {

    static class PriceTool {
        @Tool(name = "lookup_price", description = "查询商品价格")
        public String lookupPrice(@ToolParam(description = "SKU 编号") String sku) {
            return sku + ": $99";
        }
    }

    static class EchoTool {
        @Tool(name = "echo", description = "原样返回文本")
        public String echo(@ToolParam(description = "文本") String text) {
            return text;
        }
    }

    @Test
    @DisplayName("5.1 观察 TraceAdvisor 与 ToolCallback 装饰器发出的完整生命周期事件顺序")
    void observeEventTimeline() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("lookup_price", "{\"sku\":\"SAI-001\"}"))
                .enqueueText("商品 SAI-001 的价格是 $99。");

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
                    case AgentEvent.ToolExecutionStart start ->
                            timeline.add("tool_start:" + start.toolName());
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
    @DisplayName("5.2 AgentLoop 自动将事件流整理为结构化 LoopResult.trace")
    void structuredTraceViaAgentLoop() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("echo", "{\"text\":\"hello spring ai\"}"))
                .enqueueText("回显完成：hello spring ai");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "请调用 echo 工具",
                List.of(ToolCallbacks.from(new EchoTool()))
        );

        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        assertEquals(2, result.iterations());
        assertEquals("回显完成：hello spring ai", result.answer());

        assertEquals("tool_calls", result.trace().get(0).outcome());
        assertEquals("echo", result.trace().get(0).toolEvents().get(0).tool());
        assertEquals("hello spring ai", result.trace().get(0).toolEvents().get(0).result());

        assertEquals("answer", result.trace().get(1).outcome());
        assertTrue(result.trace().get(1).toolEvents().isEmpty());
    }
}
