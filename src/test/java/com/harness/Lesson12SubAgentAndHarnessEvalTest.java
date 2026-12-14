package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.agent.Guardrail;
import com.harness.coding.WorkspaceEnvironment;
import com.harness.coding.WorkspaceTools;
import com.harness.eval.AgentEvalRunner;
import com.harness.subagent.SubAgentTool;
import com.harness.support.FauxChatModel;
import com.harness.tools.ToolShowcase;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 12 课（Spring AI 2.0）：子智能体上下文隔离与 Agent 轨迹回归评测闭环
 */
@DisplayName("Lesson 12: Spring AI 子智能体隔离与轨迹回归评测")
class Lesson12SubAgentAndHarnessEvalTest {

    @Test
    @DisplayName("12.1 子智能体上下文隔离：子会话内部执行 4 轮只读检索，主会话记忆仅保留精炼问答")
    void subAgentIsolatesNoisyResearchFromParentContext(@TempDir Path tempDir) throws Exception {
        Path svc = tempDir.resolve("src/AuthService.java");
        Files.createDirectories(svc.getParent());
        Files.writeString(svc, "public class AuthService {\n  static final int TOKEN_TTL_SEC = 3600;\n}\n",
                StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            FauxChatModel childModel = new FauxChatModel()
                    .enqueueToolCalls(toolCall("list_files", "{}"))
                    .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"TOKEN_TTL_SEC\"}"))
                    .enqueueToolCalls(toolCall("read_file", "{\"path\":\"src/AuthService.java\"}"))
                    .enqueueText("在 src/AuthService.java 第 2 行找到 TOKEN_TTL_SEC = 3600 秒。");

            SubAgentTool subAgent = new SubAgentTool(childModel, WorkspaceTools.readOnly(env), 6);

            FauxChatModel parentModel = new FauxChatModel()
                    .enqueueToolCalls(toolCall("delegate_subtask", "{\"goal\":\"查找 TOKEN_TTL_SEC 定义\"}"))
                    .enqueueText("TOKEN_TTL_SEC 定义在 src/AuthService.java:2，取值 3600 秒。");

            try (AgentSession parentSession = AgentSession.builder()
                    .model(parentModel)
                    .tools(subAgent.asTools())
                    .build()) {
                parentSession.prompt("帮我查 Token 过期时间");

                assertEquals(4, subAgent.totalSubIterations());
                assertEquals(2, parentModel.callCount());
                assertEquals(2, parentSession.messages().size()); // MessageChatMemoryAdvisor stores clean user + final assistant
                assertTrue(parentSession.getLastAssistantText().contains("3600"));
            }
        }
    }

    @Test
    @DisplayName("12.2 Agent 轨迹回归评测：批量统计通过率、幻觉失败与护栏熔断")
    void agentTrajectoryRegressionEvaluation() {
        List<ToolCallback> weatherTools = List.of(ToolCallbacks.from(new ToolShowcase.WeatherLookupTool()));

        List<AgentEvalRunner.AgentEvalCase> suite = List.of(
                new AgentEvalRunner.AgentEvalCase(
                        "weather-happy-path",
                        "正常查天气并在 3 步内完成",
                        () -> AgentLoop.run(
                                new FauxChatModel()
                                        .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}"))
                                        .enqueueText("东京当前气温 22.0°C。"),
                                "东京现在多少度？",
                                weatherTools
                        ),
                        res -> res.answer().contains("22.0")
                                ? new AgentHarness.VerifyResult(true, "Accurate temperature")
                                : new AgentHarness.VerifyResult(false, "Missing temperature"),
                        3
                ),
                new AgentEvalRunner.AgentEvalCase(
                        "weather-hallucination",
                        "跳过工具瞎编应判失败",
                        () -> AgentLoop.run(
                                new FauxChatModel().enqueueText("大概 30 度吧。"),
                                "东京现在多少度？",
                                weatherTools
                        ),
                        res -> {
                            boolean usedTool = res.trace().stream()
                                    .flatMap(i -> i.toolEvents().stream())
                                    .anyMatch(e -> "get_weather".equals(e.tool()));
                            return usedTool
                                    ? new AgentHarness.VerifyResult(true, "Tool verified")
                                    : new AgentHarness.VerifyResult(false, "Skipped get_weather tool");
                        },
                        3
                ),
                new AgentEvalRunner.AgentEvalCase(
                        "weather-loop-guardrail",
                        "死循环被护栏刹停",
                        () -> AgentLoop.run(
                                new FauxChatModel()
                                        .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}"))
                                        .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}"))
                                        .enqueueToolCalls(toolCall("get_weather", "{\"city\":\"Tokyo\",\"unit\":\"CELSIUS\"}")),
                                "死循环测试",
                                weatherTools,
                                AgentLoop.LoopOptions.builder().guardrails(Guardrail.maxIterations(2)).build()
                        ),
                        res -> res.stoppedBy() == AgentLoop.StoppedBy.MODEL
                                ? new AgentHarness.VerifyResult(true, "Completed")
                                : new AgentHarness.VerifyResult(false, "Aborted by " + res.stoppedBy()),
                        3
                )
        );

        AgentEvalRunner.EvalReport report = AgentEvalRunner.evaluate(suite);
        assertEquals(3, report.total());
        assertEquals(1, report.passedCount());
        assertEquals(1, report.guardrailTrips());
        assertTrue(report.formatSummaryTable().contains("Skipped get_weather tool"));
    }

    @Test
    @DisplayName("12.3 回归测试（AUD-022）：禁止子 Agent 递归委派自己，且触顶护栏时保留已有调研预览")
    void subAgentBlocksRecursionAndPreservesPartialFindings(@TempDir Path tempDir) throws Exception {
        Files.writeString(tempDir.resolve("README.txt"), "TOKEN_TTL=3600\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            FauxChatModel loopingChild = new FauxChatModel()
                    .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"TOKEN_TTL\"}"))
                    .enqueueToolCalls(toolCall("list_files", "{}"))
                    .enqueueText("不会到达");

            SubAgentTool sub = new SubAgentTool(loopingChild, WorkspaceTools.readOnly(env), 1);
            assertThrows(IllegalArgumentException.class, () -> new SubAgentTool(loopingChild, sub.asTools(), 3));

            String report = sub.delegateSubtask("查 TOKEN_TTL");
            assertTrue(report.contains("stoppedBy=GUARDRAIL"));
            assertTrue(report.contains("Partial Findings Before Guardrail Stop"));
            assertTrue(report.contains("TOKEN_TTL=3600"));
        }
    }

    @Test
    @DisplayName("12.4 回归测试（AUD-034）：单个评测用例抛异常时被隔离为 FAIL，不阻断其余用例")
    void agentEvalRunnerIsolatesSingleCaseException() {
        List<AgentEvalRunner.AgentEvalCase> suite = List.of(
                new AgentEvalRunner.AgentEvalCase(
                        "crashing-case",
                        "模拟意外异常",
                        () -> {
                            throw new RuntimeException("simulated network crash");
                        },
                        res -> new AgentHarness.VerifyResult(true, "ok"),
                        3
                ),
                new AgentEvalRunner.AgentEvalCase(
                        "healthy-case",
                        "正常用例继续运行",
                        () -> AgentLoop.run(new FauxChatModel().enqueueText("OK"), "hi", List.of()),
                        res -> new AgentHarness.VerifyResult(true, "healthy"),
                        3
                )
        );

        AgentEvalRunner.EvalReport report = AgentEvalRunner.evaluate(suite);
        assertEquals(2, report.total());
        assertEquals(1, report.passedCount());
        assertFalse(report.outcomes().get(0).passed());
        assertTrue(report.outcomes().get(0).reason().contains("simulated network crash"));
        assertTrue(report.outcomes().get(1).passed());
    }
}
