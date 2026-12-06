package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 4 课：Spring AI `@Tool` + `@ToolParam` + 递归 `ToolCallingAdvisor` 工具闭环与错误自恢复
 */
@DisplayName("Lesson 04: Spring AI @Tool 工具闭环与错误自恢复")
class Lesson04CustomToolsTest {

    static class WeatherTool {
        private final Map<String, String> db = Map.of(
                "Tokyo", "晴天 22°C",
                "London", "小雨 13°C"
        );

        @Tool(name = "get_weather", description = "查询指定城市的实时天气")
        public String getWeather(@ToolParam(description = "城市英文名，例如 Tokyo、London") String city) {
            return city + ": " + db.getOrDefault(city, "未知城市");
        }
    }

    static class CalculatorTool {
        @Tool(name = "divide", description = "计算 a / b")
        public String divide(
                @ToolParam(description = "被除数") double a,
                @ToolParam(description = "除数") double b
        ) {
            if (b == 0) {
                throw new IllegalArgumentException("除数不能为 0");
            }
            return String.valueOf(a / b);
        }
    }

    @Test
    @DisplayName("4.1 完整工具闭环：Spring AI ToolCallingAdvisor 自动驱动 工具调用 -> 执行 -> 回传 -> 最终回答")
    void toolCallingAdvisorLoop() {
        AtomicBoolean sawWeather = new AtomicBoolean(false);

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\"}"))
                .enqueue(prompt -> {
                    boolean found = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .anyMatch(r -> r.responseData().contains("Tokyo: 晴天 22°C"));
                    sawWeather.set(found);
                    return FauxChatModel.textResponse("东京现在是晴天，22°C。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new WeatherTool())))
                .build()) {
            session.prompt("东京今天天气怎么样？");

            assertTrue(sawWeather.get());
            assertEquals("东京现在是晴天，22°C。", session.getLastAssistantText());
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("4.2 错误自恢复：ToolCallback 抛异常时包装为错误信息回传给模型重试")
    void toolErrorRecovery() {
        AtomicBoolean modelSawError = new AtomicBoolean(false);

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                .enqueue(prompt -> {
                    boolean sawErr = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .anyMatch(r -> r.responseData().contains("除数不能为 0"));
                    modelSawError.set(sawErr);
                    return FauxChatModel.toolCallResponse(toolCall("divide", "{\"a\":10,\"b\":2}"));
                })
                .enqueueText("10 除以 2 等于 5.0。");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new CalculatorTool())))
                .build()) {
            session.prompt("帮我做除法，出错就换个非零除数重试");

            assertTrue(modelSawError.get());
            assertEquals("10 除以 2 等于 5.0。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }
}
