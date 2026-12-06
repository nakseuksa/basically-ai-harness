package com.harness;

import com.harness.agent.AgentSession;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 4 课：用 LangChain4j `@Tool` + `@P` 给模型装上“双手”
 *
 * 观察两个关键能力：
 *   1. 工具闭环：模型发出 ToolExecutionRequest → LangChain4j DefaultToolExecutor 反序列化强类型参数并执行 → 回传 ToolExecutionResultMessage → 模型继续推理。
 *   2. 错误自恢复：工具抛出异常不会崩掉进程，而是把错误信息包装为工具结果喂回给模型，触发重试！
 */
@DisplayName("Lesson 04: 自定义工具与错误自恢复")
class Lesson04CustomToolsTest {

    static class WeatherTool {
        private final Map<String, String> db = Map.of(
                "Tokyo", "晴天 22°C",
                "London", "小雨 13°C"
        );

        @Tool(name = "get_weather", value = "查询指定城市的实时天气")
        public String getWeather(@P("城市英文名，例如 Tokyo、London") String city) {
            return city + ": " + db.getOrDefault(city, "未知城市");
        }
    }

    static class CalculatorTool {
        @Tool(name = "divide", value = "计算 a / b")
        public String divide(@P("被除数") double a, @P("除数") double b) {
            if (b == 0) {
                throw new IllegalArgumentException("除数不能为 0");
            }
            return String.valueOf(a / b);
        }
    }

    @Test
    @DisplayName("4.1 工具调用闭环：模型调工具 -> 执行 -> 回传结果 -> 汇总最终回答")
    void toolCallLoopEndToEnd() {
        AtomicBoolean sawWeatherInContext = new AtomicBoolean(false);

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\"}"))
                .enqueue(req -> {
                    boolean found = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .anyMatch(t -> t.contains("Tokyo: 晴天 22°C"));
                    sawWeatherInContext.set(found);
                    return FauxChatModel.textResponse("东京现在是晴天，22°C。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new WeatherTool()))
                .build()) {
            session.prompt("东京今天天气怎么样？");

            assertTrue(sawWeatherInContext.get());
            assertEquals("东京现在是晴天，22°C。", session.getLastAssistantText());
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("4.2 错误自恢复：工具抛异常时回传错误信息给模型，模型修正参数重试成功")
    void toolErrorRecovery() {
        AtomicBoolean modelSawError = new AtomicBoolean(false);

        FauxChatModel model = new FauxChatModel()
                // 第 1 轮：不小心传了 b = 0
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                // 第 2 轮：收到 "Error: 除数不能为 0"，改为 b = 2 重试
                .enqueue(req -> {
                    boolean sawErr = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .anyMatch(t -> t.contains("除数不能为 0"));
                    modelSawError.set(sawErr);
                    return FauxChatModel.toolCallResponse(toolCall("divide", "{\"a\":10,\"b\":2}"));
                })
                // 第 3 轮：给出最终答案
                .enqueueText("10 除以 2 等于 5.0。");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new CalculatorTool()))
                .build()) {
            session.prompt("帮我做除法，如果出错请换非零除数重试");

            assertTrue(modelSawError.get());
            assertEquals("10 除以 2 等于 5.0。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }
}
