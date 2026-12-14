package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import com.harness.tools.DynamicApiToolFactory;
import com.harness.tools.ToolShowcase;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 04 课（Spring AI 2.0）：动态 ToolCallback、单轮多工具批量调用与工具错误自愈
 */
@DisplayName("Lesson 04: Spring AI 动态工具、单轮多工具与错误自愈")
class Lesson04AdvancedToolPatternsTest {

    @Test
    @DisplayName("4.1 编程式动态 ToolCallback：运行期组装 JSON Schema 并执行自定义插件回调（零注解）")
    void programmaticDynamicSchemaTool() {
        ToolCallback issueTool = DynamicApiToolFactory.createDynamicTool(
                "fetch_issue",
                "查询工单详情（运行期动态注册）",
                Map.of("repo", "owner/repo", "issueNumber", "Issue 编号"),
                List.of("repo", "issueNumber"),
                args -> "Issue #" + args.get("issueNumber") + " in " + args.get("repo") + ": [OPEN] Fix context trimming"
        );

        AtomicReference<String> seen = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("fetch_issue", "{\"repo\":\"acme/harness\",\"issueNumber\":\"42\"}"))
                .enqueue(prompt -> {
                    String res = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    seen.set(res);
                    return FauxChatModel.textResponse("Issue #42 状态为 OPEN：Fix context trimming。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(issueTool))
                .build()) {
            session.prompt("查 acme/harness 42 号 Issue");
            assertTrue(seen.get().contains("Fix context trimming"));
            assertTrue(session.getLastAssistantText().contains("OPEN"));
        }
    }

    @Test
    @DisplayName("4.2 单轮多工具批量调用：一次 AssistantMessage 请求 3 个工具，精确按 id 回传")
    void singleTurnMultiToolBatchExecution() {
        AssistantMessage.ToolCall c1 = new AssistantMessage.ToolCall(
                "call_weather_tokyo", "function", "get_weather", "{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}");
        AssistantMessage.ToolCall c2 = new AssistantMessage.ToolCall(
                "call_weather_london", "function", "get_weather", "{\"city\":\"London\",\"unit\":\"CELSIUS\"}");
        AssistantMessage.ToolCall c3 = new AssistantMessage.ToolCall(
                "call_fx_usd_jpy", "function", "convert_currency", "{\"amount\":100,\"from\":\"USD\",\"to\":\"JPY\"}");

        Map<String, String> byId = new LinkedHashMap<>();
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(c1, c2, c3)
                .enqueue(prompt -> {
                    prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .forEach(r -> byId.put(r.id(), r.responseData()));
                    return FauxChatModel.textResponse("东京 22°C、伦敦 13°C，100 USD ≈ 15000 JPY。");
                });

        List<ToolCallback> tools = new ArrayList<>();
        tools.addAll(List.of(ToolCallbacks.from(new ToolShowcase.WeatherLookupTool())));
        tools.addAll(List.of(ToolCallbacks.from(new DynamicApiToolFactory.ExchangeRateTool())));

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(tools)
                .build()) {
            session.prompt("同时查东京伦敦气温并换算 100 美元到日元");
            assertEquals(3, byId.size());
            assertEquals("Tokyo: 22.0°C", byId.get("call_weather_tokyo"));
            assertEquals("London: 13.0°C", byId.get("call_weather_london"));
            assertTrue(byId.get("call_fx_usd_jpy").contains("15000.00 JPY"));
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("4.3 工具异常自恢复：抛出异常不崩溃，包装装饰器解包根因反馈给模型触发修正参数重试")
    void toolExceptionSelfRecovery() {
        AtomicBoolean sawError = new AtomicBoolean(false);
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                .enqueue(prompt -> {
                    boolean found = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .anyMatch(r -> r.responseData().contains("除数不能为 0"));
                    sawError.set(found);
                    return FauxChatModel.toolCallResponse(toolCall("divide", "{\"a\":10,\"b\":2}"));
                })
                .enqueueText("修正除数后结果是 5.0。");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(ToolCallbacks.from(new DynamicApiToolFactory.CalculatorTool())))
                .build()) {
            session.prompt("计算除法并在出错时修正除数");
            assertTrue(sawError.get());
            assertEquals("修正除数后结果是 5.0。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }
}
