package com.harness;

import com.harness.agent.AgentSession;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import com.harness.tools.DynamicApiToolFactory;
import com.harness.tools.ToolShowcase;
import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 04 课：工具工程（下）—— 编程式动态 Schema 工具、单轮多工具批量调用与可行动错误自愈
 */
@DisplayName("Lesson 04: 动态工具、单轮多工具与错误自愈")
class Lesson04AdvancedToolPatternsTest {

    @Test
    @DisplayName("4.1 编程式动态工具：运行期构建 JSON Schema 并执行自定义插件回调（零注解）")
    void programmaticDynamicSchemaTool() {
        ToolDefinition githubIssueTool = DynamicApiToolFactory.createDynamicTool(
                "fetch_issue",
                "根据仓库名与 Issue 编号查询工单详情（运行期动态注册）",
                Map.of("repo", "owner/repo 格式仓库名", "issueNumber", "Issue 编号"),
                List.of("repo", "issueNumber"),
                args -> "Issue #" + args.get("issueNumber") + " in " + args.get("repo") + ": [OPEN] Fix context trimming"
        );

        AtomicReference<String> seenResult = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("fetch_issue", "{\"repo\":\"acme/harness\",\"issueNumber\":\"42\"}"))
                .enqueue(req -> {
                    String res = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    seenResult.set(res);
                    return FauxChatModel.textResponse("Issue #42 当前状态为 OPEN：Fix context trimming。");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(List.of(githubIssueTool))
                .build()) {
            session.prompt("帮我查一下 acme/harness 的 42 号 Issue");

            assertTrue(seenResult.get().contains("Fix context trimming"));
            assertTrue(session.getLastAssistantText().contains("OPEN"));
        }
    }

    @Test
    @DisplayName("4.2 单轮多工具批量调用：一次 AiMessage 发出 3 个调用请求，按精确 toolCallId 对齐回传")
    void singleTurnMultiToolBatchExecution() {
        ToolExecutionRequest req1 = ToolExecutionRequest.builder()
                .id("call_weather_tokyo")
                .name("get_weather")
                .arguments("{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}")
                .build();
        ToolExecutionRequest req2 = ToolExecutionRequest.builder()
                .id("call_weather_london")
                .name("get_weather")
                .arguments("{\"city\":\"London\",\"unit\":\"CELSIUS\"}")
                .build();
        ToolExecutionRequest req3 = ToolExecutionRequest.builder()
                .id("call_fx_usd_jpy")
                .name("convert_currency")
                .arguments("{\"amount\":100,\"from\":\"USD\",\"to\":\"JPY\"}")
                .build();

        Map<String, String> resultsByCallId = new LinkedHashMap<>();

        FauxChatModel model = new FauxChatModel()
                // 模型在单轮内同时发起 3 个工具调用
                .enqueueToolCalls(req1, req2, req3)
                .enqueue(req -> {
                    req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(ToolExecutionResultMessage.class::cast)
                            .forEach(m -> resultsByCallId.put(m.id(), m.text()));
                    return FauxChatModel.textResponse("东京 22°C、伦敦 13°C，100 USD ≈ 15000 JPY。");
                });

        List<ToolDefinition> combinedTools = new ArrayList<>();
        combinedTools.addAll(ToolDefinition.fromAnnotated(new ToolShowcase.WeatherLookupTool()));
        combinedTools.addAll(ToolDefinition.fromAnnotated(new DynamicApiToolFactory.ExchangeRateTool()));

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(combinedTools)
                .build()) {
            session.prompt("同时帮我查东京和伦敦气温，并换算 100 美元等于多少日元");

            assertEquals(3, resultsByCallId.size());
            assertEquals("Tokyo: 22.0°C", resultsByCallId.get("call_weather_tokyo"));
            assertEquals("London: 13.0°C", resultsByCallId.get("call_weather_london"));
            assertTrue(resultsByCallId.get("call_fx_usd_jpy").contains("15000.00 JPY"));
            assertEquals(2, model.callCount());
        }
    }

    @Test
    @DisplayName("4.3 工具异常自恢复：抛出异常不崩溃，解包根因反馈给模型触发修正参数重试")
    void toolExceptionSelfRecovery() {
        AtomicBoolean modelSawRootError = new AtomicBoolean(false);

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("divide", "{\"a\":10,\"b\":0}"))
                .enqueue(req -> {
                    boolean sawErr = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .anyMatch(t -> t.contains("除数不能为 0"));
                    modelSawRootError.set(sawErr);
                    return FauxChatModel.toolCallResponse(toolCall("divide", "{\"a\":10,\"b\":2}"));
                })
                .enqueueText("修正除数后结果是 5.0。");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new DynamicApiToolFactory.CalculatorTool()))
                .build()) {
            session.prompt("帮我做除法，如果报错请换非零除数重试");

            assertTrue(modelSawRootError.get());
            assertEquals("修正除数后结果是 5.0。", session.getLastAssistantText());
            assertEquals(3, model.callCount());
        }
    }

    @Test
    @DisplayName("4.4 未知工具幻觉自恢复：模型编造不存在工具名时，回传可用工具清单引导纠偏")
    void unknownToolNameSelfRecovery() {
        AtomicReference<String> errorFeedback = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("magic_ping", "{}"))
                .enqueue(req -> {
                    String err = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    errorFeedback.set(err);
                    return FauxChatModel.toolCallResponse(toolCall("ping", "{}"));
                })
                .enqueueText("服务已确认存活（pong）。");

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(ToolDefinition.fromAnnotated(new ToolShowcase.PingTool()))
                .build()) {
            session.prompt("检查服务是否存活");

            assertTrue(errorFeedback.get().contains("Unknown tool"));
            assertTrue(errorFeedback.get().contains("ping"));
            assertEquals("服务已确认存活（pong）。", session.getLastAssistantText());
        }
    }
}
