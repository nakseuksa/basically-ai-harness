package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import com.harness.tools.ToolShowcase;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.model.tool.ToolCallingChatOptions;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 03 课（Spring AI 2.0）：强类型工具设计、枚举防呆与白名单隔离
 */
@DisplayName("Lesson 03: Spring AI 强类型工具与白名单隔离")
class Lesson03TypedToolsAndIsolationTest {

    @Test
    @DisplayName("3.1 工具白名单隔离：只向模型暴露显式注册的 ToolCallback")
    void explicitToolAllowlistIsolation() {
        AtomicReference<List<String>> declaredTools = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel().enqueue(prompt -> {
            if (prompt.getOptions() instanceof ToolCallingChatOptions opts) {
                declaredTools.set(opts.getToolCallbacks().stream()
                        .map(cb -> cb.getToolDefinition().name())
                        .toList());
            }
            return FauxChatModel.textResponse("当前仅可使用 ping 工具。");
        });

        List<ToolCallback> onlyPing = List.of(ToolCallbacks.from(new ToolShowcase.PingTool()));

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(onlyPing)
                .build()) {
            session.prompt("你有哪些工具？");
            assertEquals(List.of("ping"), declaredTools.get());
            assertEquals(List.of("ping"), session.getActiveToolNames());
        }
    }

    @Test
    @DisplayName("3.2 枚举防呆设计：Spring AI 自动生成 enum JSON Schema 并完成华氏度换算")
    void enumPokayokeToolSchemaAndLoop() {
        List<ToolCallback> weatherTools = List.of(ToolCallbacks.from(new ToolShowcase.WeatherLookupTool()));
        String schema = weatherTools.get(0).getToolDefinition().inputSchema();
        assertTrue(schema.contains("CELSIUS"));
        assertTrue(schema.contains("FAHRENHEIT"));

        AtomicReference<String> toolResult = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"FAHRENHEIT\"}"))
                .enqueue(prompt -> {
                    String res = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    toolResult.set(res);
                    return FauxChatModel.textResponse("东京当前气温约 71.6°F。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(weatherTools)
                .build()) {
            session.prompt("用华氏度告诉我东京气温");
            assertTrue(toolResult.get().contains("71.6°F"));
            assertEquals("东京当前气温约 71.6°F。", session.getLastAssistantText());
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("3.3 复杂嵌套对象工具：自动反序列化 nested record + enum + List<String>")
    void nestedRecordAndListToolCall() {
        AtomicReference<String> searchOutput = new AtomicReference<>("");
        String nestedArgs = """
                {
                  "filter": {
                    "tier": "VIP",
                    "requiredTags": ["urgent", "overseas"],
                    "minAmount": 1000
                  }
                }
                """;

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("search_orders", nestedArgs))
                .enqueue(prompt -> {
                    String res = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    searchOutput.set(res);
                    return FauxChatModel.textResponse("找到 VIP 加急海外订单 ORD-1001。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new ToolShowcase.OrderSearchTool())))
                .build()) {
            session.prompt("查询金额>=1000的VIP加急海外订单");
            assertTrue(searchOutput.get().contains("ORD-1001"));
            assertFalse(searchOutput.get().contains("ORD-1003"));
            assertTrue(session.getLastAssistantText().contains("ORD-1001"));
        }
    }

    @Test
    @DisplayName("3.4 Schema 自发现模式：先调 describe_order_schema 再调用 query_orders_by_column")
    void schemaDiscoveryTwoStepToolLoop() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("describe_order_schema", "{}"))
                .enqueueToolCalls(toolCall("query_orders_by_column", "{\"column\":\"status\",\"value\":\"PENDING\"}"))
                .enqueue(prompt -> {
                    boolean saw1004 = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .anyMatch(r -> r.responseData().contains("ORD-1004"));
                    assertTrue(saw1004);
                    return FauxChatModel.textResponse("待处理订单为 ORD-1004。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new ToolShowcase.OrderDatabaseTool())))
                .build()) {
            session.prompt("查找待处理订单");
            assertEquals("待处理订单为 ORD-1004。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }
}
