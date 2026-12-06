package com.harness;

import com.harness.agent.AgentEvent;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 5 课：可观测性与事件流（Java 21 sealed interface AgentEvent + AgentLoop Trace）
 *
 * 通过 `session.subscribe(event -> switch (event) { ... })`，
 * 我们可以用 Java 21 穷尽模式匹配实时监听每一次模型调用、工具起止与轮次结束，
 * 这正是 `AgentLoop` 构建结构化 Trace 的底层机制。
 */
@DisplayName("Lesson 05: 事件流与结构化 Trace")
class Lesson05EventsAndTracingTest {

    static class PriceTool {
        @Tool(name = "lookup_price", value = "查询商品价格")
        public String lookupPrice(@P("SKU 编号") String sku) {
            return sku + ": $99";
        }
    }

    static class EchoTool {
        @Tool(name = "echo", value = "原样返回文本")
        public String echo(@P("文本") String text) {
            return text;
        }
    }

    @Test
    @DisplayName("5.1 观察 AgentSession.subscribe() 发出的完整生命周期事件顺序")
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
    @DisplayName("5.2 AgentLoop 自动将事件流整理为结构化 LoopResult.trace")
    void structuredTraceViaAgentLoop() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("echo", "{\"text\":\"hello java\"}"))
                .enqueueText("回显完成：hello java");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "请调用 echo 工具",
                ToolDefinition.fromAnnotated(new EchoTool())
        );

        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        assertEquals(2, result.iterations());
        assertEquals("回显完成：hello java", result.answer());

        assertEquals("tool_calls", result.trace().get(0).outcome());
        assertEquals("echo", result.trace().get(0).toolEvents().get(0).tool());
        assertEquals("hello java", result.trace().get(0).toolEvents().get(0).result());

        assertEquals("answer", result.trace().get(1).outcome());
        assertTrue(result.trace().get(1).toolEvents().isEmpty());
    }
}
