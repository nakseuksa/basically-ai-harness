package com.harness;

import com.harness.agent.AgentSession;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import com.harness.tools.ToolShowcase;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import dev.langchain4j.model.chat.request.json.JsonEnumSchema;
import dev.langchain4j.model.chat.request.json.JsonObjectSchema;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 03 课：工具工程（上）—— 强类型声明式工具、防呆参数设计与白名单隔离
 */
@DisplayName("Lesson 03: 强类型工具设计与白名单隔离")
class Lesson03TypedToolsAndIsolationTest {

    @Test
    @DisplayName("3.1 工具白名单隔离：模型只能看到显式传入的 ToolSpecification，绝不泄漏多余工具")
    void explicitToolAllowlistIsolation() {
        AtomicReference<List<String>> declaredTools = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel().enqueue(req -> {
            declaredTools.set(req.toolSpecifications().stream()
                    .map(ToolSpecification::name)
                    .toList());
            return FauxChatModel.textResponse("当前仅可使用 ping 工具。");
        });

        List<ToolDefinition> onlyPing = ToolDefinition.fromAnnotated(new ToolShowcase.PingTool());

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
    @DisplayName("3.2 枚举防呆设计（Pokayoke）：Java Enum 自动生成 JSON Schema enum 约束并完成华氏度换算")
    void enumPokayokeToolSchemaAndLoop() {
        List<ToolDefinition> weatherTools = ToolDefinition.fromAnnotated(new ToolShowcase.WeatherLookupTool());
        JsonObjectSchema params = weatherTools.get(0).specification().parameters();
        assertInstanceOf(JsonEnumSchema.class, params.properties().get("unit"));
        JsonEnumSchema unitSchema = (JsonEnumSchema) params.properties().get("unit");
        assertTrue(unitSchema.enumValues().containsAll(List.of("CELSIUS", "FAHRENHEIT")));

        AtomicReference<String> toolResultSeenByModel = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"FAHRENHEIT\"}"))
                .enqueue(req -> {
                    String res = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    toolResultSeenByModel.set(res);
                    return FauxChatModel.textResponse("东京当前气温约 71.6°F。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(weatherTools)
                .build()) {
            session.prompt("用华氏度告诉我东京现在多少度？");
            assertEquals("Tokyo: 71.6°F", toolResultSeenByModel.get());
            assertEquals("东京当前气温约 71.6°F。", session.getLastAssistantText());
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("3.3 复杂嵌套对象工具：LangChain4j 自动反序列化 nested record + enum + List<String>")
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
                .enqueue(req -> {
                    String res = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    searchOutput.set(res);
                    return FauxChatModel.textResponse("找到 1 笔符合条件的 VIP 加急海外订单：ORD-1001（$1280）。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new ToolShowcase.OrderSearchTool()))
                .build()) {
            session.prompt("查找金额 >= 1000 且带 urgent、overseas 标签的 VIP 订单");

            assertTrue(searchOutput.get().contains("ORD-1001"));
            assertFalse(searchOutput.get().contains("ORD-1003"));
            assertTrue(session.getLastAssistantText().contains("ORD-1001"));
        }
    }

    @Test
    @DisplayName("3.4 Schema 自发现模式：先调 describe_order_schema 了解字段，再精确查询订单")
    void schemaDiscoveryTwoStepToolLoop() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("describe_order_schema", "{}"))
                .enqueueToolCalls(toolCall("query_orders_by_column", "{\"column\":\"status\",\"value\":\"PENDING\"}"))
                .enqueue(req -> {
                    boolean sawOrder1004 = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .anyMatch(t -> t.contains("ORD-1004"));
                    assertTrue(sawOrder1004);
                    return FauxChatModel.textResponse("当前待处理（PENDING）的订单是 ORD-1004。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new ToolShowcase.OrderDatabaseTool()))
                .build()) {
            session.prompt("帮我查一下有哪些待处理订单");

            assertEquals("当前待处理（PENDING）的订单是 ORD-1004。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }

    static class BasePingTool {
        @dev.langchain4j.agent.tool.Tool(name = "ping", value = "base ping")
        public String ping() {
            return "base";
        }
    }

    static class SubPingTool extends BasePingTool {
        @Override
        @dev.langchain4j.agent.tool.Tool(name = "ping", value = "sub ping")
        public String ping() {
            return "sub";
        }
    }

    @Test
    @DisplayName("3.5 回归测试：子类覆写 @Tool 按名去重且 AgentSession 拒绝重名工具注册")
    void deduplicatesInheritedToolsAndRejectsDuplicates() {
        List<ToolDefinition> defs = ToolDefinition.fromAnnotated(new SubPingTool());
        assertEquals(1, defs.size());
        assertEquals("ping", defs.get(0).name());
        assertEquals("sub ping", defs.get(0).specification().description());

        List<ToolDefinition> duplicateList = List.of(defs.get(0), defs.get(0));
        assertThrows(IllegalArgumentException.class, () -> AgentSession.builder()
                .model(new FauxChatModel())
                .tools(duplicateList)
                .build());
    }
}
