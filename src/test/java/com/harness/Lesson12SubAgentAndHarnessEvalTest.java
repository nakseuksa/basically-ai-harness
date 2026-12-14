package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.agent.AgentSession;
import com.harness.agent.Guardrail;
import com.harness.agent.ToolDefinition;
import com.harness.coding.WorkspaceEnvironment;
import com.harness.coding.WorkspaceTools;
import com.harness.eval.AgentEvalRunner;
import com.harness.subagent.SubAgentTool;
import com.harness.support.FauxChatModel;
import com.harness.tools.ToolShowcase;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 12 课：子智能体上下文隔离（SubAgentTool）与 Agent 轨迹回归评测闭环（AgentEvalRunner）
 */
@DisplayName("Lesson 12: 子智能体上下文隔离与 Agent 回归评测闭环")
class Lesson12SubAgentAndHarnessEvalTest {

    @Test
    @DisplayName("12.1 子智能体上下文隔离：子会话内部执行 3 轮只读检索，主会话上下文仅增长 1 份精炼报告")
    void subAgentIsolatesNoisyResearchFromParentContext(@TempDir Path tempDir) throws Exception {
        Path svc = tempDir.resolve("src/AuthService.java");
        Files.createDirectories(svc.getParent());
        Files.writeString(svc, "public class AuthService {\n  static final int TOKEN_TTL_SEC = 3600;\n}\n",
                StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            // 子智能体模型：在隔离会话中执行 list_files -> grep_search -> read_file -> 汇总报告
            FauxChatModel childModel = new FauxChatModel()
                    .enqueueToolCalls(toolCall("list_files", "{}"))
                    .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"TOKEN_TTL_SEC\"}"))
                    .enqueueToolCalls(toolCall("read_file", "{\"path\":\"src/AuthService.java\"}"))
                    .enqueueText("在 src/AuthService.java 第 2 行找到 TOKEN_TTL_SEC = 3600 秒。");

            // 注意：子智能体只被授予 WorkspaceTools.readOnly(env)，天然无法修改文件！
            SubAgentTool subAgent = new SubAgentTool(childModel, WorkspaceTools.readOnly(env), 6);

            // 主智能体模型：只需委派子任务并汇总
            FauxChatModel parentModel = new FauxChatModel()
                    .enqueueToolCalls(toolCall("delegate_subtask", "{\"goal\":\"查找 TOKEN_TTL_SEC 定义位置与取值\"}"))
                    .enqueueText("已定位：TOKEN_TTL_SEC 定义在 src/AuthService.java:2，默认 3600 秒。");

            try (AgentSession parentSession = AgentSession.builder()
                    .model(parentModel)
                    .tools(subAgent.asTools())
                    .build()) {
                parentSession.prompt("帮我查一下项目里的 Token 过期时间配置");

                // 子智能体跑了 4 轮（3 次工具 + 1 次汇总），主会话历史里只有 4 条干净消息（user + aiCall + toolReport + aiFinal）
                assertEquals(4, subAgent.totalSubIterations());
                assertEquals(4, parentSession.messages().size());
                assertEquals(2, parentModel.callCount());
                assertTrue(parentSession.getLastAssistantText().contains("3600"));
            }
        }
    }

    @Test
    @DisplayName("12.2 Agent 轨迹回归评测：批量统计通过率、步数预算超标、幻觉失败与护栏熔断")
    void agentTrajectoryRegressionEvaluation() {
        List<ToolDefinition> weatherTools = ToolDefinition.fromAnnotated(new ToolShowcase.WeatherLookupTool());

        List<AgentEvalRunner.AgentEvalCase> suite = List.of(
                // Case 1: 正常调工具且在预算内 -> PASS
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
                                ? new AgentHarness.VerifyResult(true, "Accurate temperature reported")
                                : new AgentHarness.VerifyResult(false, "Missing temperature 22.0"),
                        3
                ),
                // Case 2: 跳过工具瞎编 -> Verify FAIL
                new AgentEvalRunner.AgentEvalCase(
                        "weather-hallucination",
                        "跳过工具瞎编气温应被判失败",
                        () -> AgentLoop.run(
                                new FauxChatModel().enqueueText("东京大概 30 度吧。"),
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
                // Case 3: 死循环触发护栏熔断 -> FAIL 且统计 guardrailTrips=1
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
                                AgentLoop.LoopOptions.builder()
                                        .guardrails(Guardrail.maxIterations(2))
                                        .build()
                        ),
                        res -> res.stoppedBy() == AgentLoop.StoppedBy.MODEL
                                ? new AgentHarness.VerifyResult(true, "Completed normally")
                                : new AgentHarness.VerifyResult(false, "Aborted by " + res.stoppedBy()),
                        3
                )
        );

        AgentEvalRunner.EvalReport report = AgentEvalRunner.evaluate(suite);

        assertEquals(3, report.total());
        assertEquals(1, report.passedCount());
        assertEquals(1.0 / 3.0, report.passRate(), 0.001);
        assertEquals(1, report.guardrailTrips());
        assertTrue(report.formatSummaryTable().contains("weather-happy-path"));
        assertTrue(report.formatSummaryTable().contains("Skipped get_weather tool"));
    }

    @Test
    @DisplayName("12.3 回归测试（AUD-022）：禁止子 Agent 递归委派自己，且子会话触顶护栏时保留已有调研摘要")
    void subAgentBlocksRecursionAndPreservesPartialFindings(@TempDir Path tempDir) throws Exception {
        Files.writeString(tempDir.resolve("README.txt"), "TOKEN_TTL=3600\n", StandardCharsets.UTF_8);

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(tempDir)) {
            FauxChatModel loopingChild = new FauxChatModel()
                    .enqueueToolCalls(toolCall("grep_search", "{\"pattern\":\"TOKEN_TTL\"}"))
                    .enqueueToolCalls(toolCall("list_files", "{}"))
                    .enqueueText("不会到达");

            SubAgentTool sub = new SubAgentTool(loopingChild, WorkspaceTools.readOnly(env), 1);
            // 禁止把 delegate_subtask 自身放进子工具列表
            assertThrows(IllegalArgumentException.class, () -> new SubAgentTool(loopingChild, sub.asTools(), 3));

            String report = sub.delegateSubtask("查 TOKEN_TTL");
            assertTrue(report.contains("stoppedBy=GUARDRAIL"));
            assertTrue(report.contains("Partial Findings Before Guardrail Stop"));
            assertTrue(report.contains("TOKEN_TTL=3600"));
        }
    }

    @Test
    @DisplayName("12.4 回归测试（AUD-034）：单个评测用例抛异常时被隔离为 FAIL，不阻断后续用例执行")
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
                        "正常用例应继续执行",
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
