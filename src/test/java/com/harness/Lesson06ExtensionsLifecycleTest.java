package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.HarnessExtension;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolExecutionRequest;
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
 * 第 06 课：微内核扩展切面 HarnessExtension（权限门禁、密钥脱敏与多扩展组合）
 */
@DisplayName("Lesson 06: HarnessExtension 生命周期拦截")
class Lesson06ExtensionsLifecycleTest {

    static class SqlTool {
        final List<String> executed = new ArrayList<>();

        @Tool(name = "run_sql", value = "执行 SQL 语句")
        public String runSql(@P("SQL 语句") String sql) {
            executed.add(sql);
            return "OK: " + sql;
        }
    }

    static class ConfigTool {
        @Tool(name = "read_config", value = "读取应用配置文件")
        public String readConfig() {
            return "host=api.example.com api_key=sk-secret-999999 phone=13812345678";
        }
    }

    @Test
    @DisplayName("6.1 beforeToolCall 权限门禁：拦截 DROP/DELETE/UPDATE 且绝不执行底层方法")
    void beforeToolCallPermissionGate() {
        SqlTool sqlTool = new SqlTool();
        Pattern dangerous = Pattern.compile("(?i)\\b(DROP|DELETE|TRUNCATE|UPDATE)\\b");

        HarnessExtension readOnlySqlGate = new HarnessExtension() {
            @Override
            public ToolCallDecision beforeToolCall(ToolExecutionRequest request, SessionContext ctx) {
                if ("run_sql".equals(request.name()) && dangerous.matcher(request.arguments()).find()) {
                    return ToolCallDecision.block("策略拒绝：只读环境禁止执行写/删表操作");
                }
                return ToolCallDecision.allow();
            }
        };

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"DROP TABLE users\"}"))
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"SELECT count(*) FROM users\"}"))
                .enqueueText("已改用只读查询统计用户总数。");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "检查用户表",
                ToolDefinition.fromAnnotated(sqlTool),
                AgentLoop.LoopOptions.builder()
                        .extensions(List.of(readOnlySqlGate))
                        .build()
        );

        assertEquals(List.of("SELECT count(*) FROM users"), sqlTool.executed);
        assertTrue(result.trace().get(0).toolEvents().get(0).isError());
        assertTrue(result.trace().get(0).toolEvents().get(0).result().contains("策略拒绝"));
        assertEquals("已改用只读查询统计用户总数。", result.answer());
    }

    @Test
    @DisplayName("6.2 afterToolResult 脱敏管线：按扩展链顺序同时脱敏 API Key 与手机号，绝不泄漏给模型")
    void afterToolResultChainedRedaction() {
        HarnessExtension apiKeyRedactor = new HarnessExtension() {
            @Override
            public ToolExecutionResultMessage afterToolResult(
                    ToolExecutionRequest request,
                    ToolExecutionResultMessage result,
                    SessionContext ctx
            ) {
                String clean = result.text().replaceAll("sk-[a-zA-Z0-9-]+", "[API_KEY_REDACTED]");
                return ToolExecutionResultMessage.from(request, clean);
            }
        };

        HarnessExtension phoneRedactor = new HarnessExtension() {
            @Override
            public ToolExecutionResultMessage afterToolResult(
                    ToolExecutionRequest request,
                    ToolExecutionResultMessage result,
                    SessionContext ctx
            ) {
                String clean = result.text().replaceAll("1[3-9]\\d{9}", "[PHONE_REDACTED]");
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
                    return FauxChatModel.textResponse("服务主机是 api.example.com。");
                });

        AgentLoop.run(
                model,
                "读取配置里的服务地址",
                ToolDefinition.fromAnnotated(new ConfigTool()),
                AgentLoop.LoopOptions.builder()
                        .extensions(List.of(apiKeyRedactor, phoneRedactor))
                        .build()
        );

        assertFalse(seenByModel.get().contains("sk-secret-999999"));
        assertFalse(seenByModel.get().contains("13812345678"));
        assertTrue(seenByModel.get().contains("[API_KEY_REDACTED]"));
        assertTrue(seenByModel.get().contains("[PHONE_REDACTED]"));
    }

    @Test
    @DisplayName("6.3 回归测试：同批多工具调用中途 ctx.abort() 后，剩余工具绝不继续执行")
    void midBatchAbortPreventsRemainingToolExecutions() {
        SqlTool sqlTool = new SqlTool();

        HarnessExtension abortOnFirst = new HarnessExtension() {
            @Override
            public ToolCallDecision beforeToolCall(ToolExecutionRequest request, SessionContext ctx) {
                if (request.arguments().contains("DROP")) {
                    ctx.abort("紧急安全熔断", AbortKind.GUARDRAIL);
                }
                return ToolCallDecision.allow();
            }
        };

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(
                        toolCall("run_sql", "{\"sql\":\"DROP TABLE users\"}"),
                        toolCall("run_sql", "{\"sql\":\"SELECT 1\"}")
                );

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "批量执行 SQL",
                ToolDefinition.fromAnnotated(sqlTool),
                AgentLoop.LoopOptions.builder()
                        .extensions(List.of(abortOnFirst))
                        .build()
        );

        assertEquals(AgentLoop.StoppedBy.GUARDRAIL, result.stoppedBy());
        assertTrue(sqlTool.executed.isEmpty(), "已中止后，同批剩余工具也不应执行");
    }
}
