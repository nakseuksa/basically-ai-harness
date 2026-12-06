package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.HarnessExtension;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolExecutionRequest;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 6 课：HarnessExtension 生命周期拦截（beforeToolCall / afterToolResult / onContext）
 *
 * 复刻 Pi 的“小内核 + 强扩展”设计思想，用纯 Java 接口在 3 个关键切面拦截行为：
 *   1. `beforeToolCall`  ：权限门禁，拦截危险调用且真正阻止工具执行。
 *   2. `afterToolResult` ：敏感信息脱敏（Redaction），密钥绝不进入 LLM 上下文。
 *   3. `onContext`       ：每次请求模型前动态裁剪历史窗口，防止 Context Rot。
 */
@DisplayName("Lesson 06: HarnessExtension 生命周期拦截")
class Lesson06ExtensionsLifecycleTest {

    static class SqlTool {
        final List<String> executed = new ArrayList<>();

        @Tool(name = "run_sql", value = "执行 SQL 语句")
        public String runSql(@P("SQL") String sql) {
            executed.add(sql);
            return "OK: " + sql;
        }
    }

    static class ConfigTool {
        @Tool(name = "read_config", value = "读取应用配置")
        public String readConfig() {
            return "host=api.example.com api_key=sk-secret-999999";
        }
    }

    static class StepTool {
        @Tool(name = "step", value = "执行一步操作")
        public String step(@P("步骤编号") int n) {
            return "step " + n + " ok";
        }
    }

    @Test
    @DisplayName("6.1 beforeToolCall：只读 SQL 权限门禁拦截 DROP TABLE 且不执行底层方法")
    void beforeToolCallPermissionGate() {
        SqlTool sqlTool = new SqlTool();
        Pattern dangerous = Pattern.compile("(?i)\\b(DROP|DELETE|TRUNCATE)\\b");

        HarnessExtension readOnlySqlGate = new HarnessExtension() {
            @Override
            public ToolCallDecision beforeToolCall(ToolExecutionRequest request, SessionContext ctx) {
                if ("run_sql".equals(request.name()) && dangerous.matcher(request.arguments()).find()) {
                    return ToolCallDecision.block("策略拒绝：只读环境禁止执行 DROP/DELETE/TRUNCATE");
                }
                return ToolCallDecision.allow();
            }
        };

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"DROP TABLE users\"}"))
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"SELECT count(*) FROM users\"}"))
                .enqueueText("已改用只读查询统计用户数。");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "检查用户表",
                ToolDefinition.fromAnnotated(sqlTool),
                AgentLoop.LoopOptions.builder()
                        .extensions(List.of(readOnlySqlGate))
                        .build()
        );

        // DROP TABLE 从未进入 runSql()，只有安全查询执行了
        assertEquals(List.of("SELECT count(*) FROM users"), sqlTool.executed);
        assertTrue(result.trace().get(0).toolEvents().get(0).result().contains("策略拒绝"));
        assertEquals("已改用只读查询统计用户数。", result.answer());
    }

    @Test
    @DisplayName("6.2 afterToolResult：在结果进入 LLM 上下文前自动脱敏密钥")
    void afterToolResultRedaction() {
        HarnessExtension secretRedactor = new HarnessExtension() {
            @Override
            public ToolExecutionResultMessage afterToolResult(
                    ToolExecutionRequest request,
                    ToolExecutionResultMessage result,
                    SessionContext ctx
            ) {
                String clean = result.text().replaceAll("sk-[a-zA-Z0-9-]+", "[REDACTED]");
                return ToolExecutionResultMessage.from(request, clean);
            }
        };

        AtomicReference<String> seenByModel = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("read_config", "{}"))
                .enqueue(req -> {
                    String text = req.messages().stream()
                            .filter(ToolExecutionResultMessage.class::isInstance)
                            .map(m -> ((ToolExecutionResultMessage) m).text())
                            .findFirst()
                            .orElse("");
                    seenByModel.set(text);
                    return FauxChatModel.textResponse("配置中的主机是 api.example.com。");
                });

        AgentLoop.run(
                model,
                "读取配置",
                ToolDefinition.fromAnnotated(new ConfigTool()),
                AgentLoop.LoopOptions.builder()
                        .extensions(List.of(secretRedactor))
                        .build()
        );

        assertFalse(seenByModel.get().contains("sk-secret-999999"));
        assertTrue(seenByModel.get().contains("[REDACTED]"));
    }

    @Test
    @DisplayName("6.3 onContext：每次调模型前自动裁剪超长历史（ContextManager.trimExtension）")
    void onContextWindowTrimming() {
        List<Integer> observedNonSystemCounts = new ArrayList<>();

        FauxChatModel model = new FauxChatModel()
                .enqueue(req -> {
                    observedNonSystemCounts.add(countNonSystem(req));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":1}"));
                })
                .enqueue(req -> {
                    observedNonSystemCounts.add(countNonSystem(req));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":2}"));
                })
                .enqueue(req -> {
                    observedNonSystemCounts.add(countNonSystem(req));
                    return FauxChatModel.textResponse("全部步骤完成");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "执行多步任务",
                ToolDefinition.fromAnnotated(new StepTool()),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(3)
                        .build()
        );

        // 第 3 轮原本有 5 条非 system 消息，已被裁剪至 <= 3 条
        assertTrue(observedNonSystemCounts.get(2) <= 3);
        assertTrue(result.trace().stream().anyMatch(AgentLoop.LoopIteration::contextTrimmed));
        assertEquals("全部步骤完成", result.answer());
    }

    private static int countNonSystem(dev.langchain4j.model.chat.request.ChatRequest req) {
        return (int) req.messages().stream()
                .filter(m -> !(m instanceof SystemMessage))
                .count();
    }
}
