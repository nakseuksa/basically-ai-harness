package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.ToolInterceptor;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 06 课（Spring AI 2.0）：ToolInterceptor 权限门禁与链式密钥脱敏
 */
@DisplayName("Lesson 06: Spring AI ToolInterceptor 切面拦截")
class Lesson06ExtensionsLifecycleTest {

    static class SqlTool {
        final List<String> executed = new ArrayList<>();

        @Tool(name = "run_sql", description = "执行 SQL 语句")
        public String runSql(@ToolParam(description = "SQL 语句") String sql) {
            executed.add(sql);
            return "OK: " + sql;
        }
    }

    static class ConfigTool {
        @Tool(name = "read_config", description = "读取应用配置文件")
        public String readConfig() {
            return "host=api.example.com api_key=sk-secret-999999 phone=13812345678";
        }
    }

    @Test
    @DisplayName("6.1 beforeToolCall 权限门禁：拦截 DROP/DELETE/UPDATE 且绝不执行底层方法")
    void beforeToolCallPermissionGate() {
        SqlTool sqlTool = new SqlTool();
        Pattern dangerous = Pattern.compile("(?i)\\b(DROP|DELETE|TRUNCATE|UPDATE)\\b");

        ToolInterceptor readOnlySqlGate = new ToolInterceptor() {
            @Override
            public Decision beforeToolCall(String toolName, String argumentsJson) {
                if ("run_sql".equals(toolName) && dangerous.matcher(argumentsJson).find()) {
                    return Decision.block("策略拒绝：只读环境禁止写/删表操作");
                }
                return Decision.allow();
            }
        };

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"DROP TABLE users\"}"))
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"SELECT count(*) FROM users\"}"))
                .enqueueText("已改用只读查询统计用户总数。");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "检查用户表",
                List.of(ToolCallbacks.from(sqlTool)),
                AgentLoop.LoopOptions.builder()
                        .toolInterceptors(List.of(readOnlySqlGate))
                        .build()
        );

        assertEquals(List.of("SELECT count(*) FROM users"), sqlTool.executed);
        assertTrue(result.trace().get(0).toolEvents().get(0).isError());
        assertTrue(result.trace().get(0).toolEvents().get(0).result().contains("策略拒绝"));
        assertEquals("已改用只读查询统计用户总数。", result.answer());
    }

    @Test
    @DisplayName("6.2 afterToolResult 链式脱敏：同时脱敏 API Key 与手机号，绝不进入 LLM 上下文")
    void afterToolResultChainedRedaction() {
        ToolInterceptor apiKeyRedactor = new ToolInterceptor() {
            @Override
            public String afterToolResult(String toolName, String argumentsJson, String result) {
                return result.replaceAll("sk-[a-zA-Z0-9-]+", "[API_KEY_REDACTED]");
            }
        };
        ToolInterceptor phoneRedactor = new ToolInterceptor() {
            @Override
            public String afterToolResult(String toolName, String argumentsJson, String result) {
                return result.replaceAll("1[3-9]\\d{9}", "[PHONE_REDACTED]");
            }
        };

        AtomicReference<String> seen = new AtomicReference<>("");
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("read_config", "{}"))
                .enqueue(prompt -> {
                    String text = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    seen.set(text);
                    return FauxChatModel.textResponse("主机是 api.example.com。");
                });

        AgentLoop.run(
                model,
                "读取配置",
                List.of(ToolCallbacks.from(new ConfigTool())),
                AgentLoop.LoopOptions.builder()
                        .toolInterceptors(List.of(apiKeyRedactor, phoneRedactor))
                        .build()
        );

        assertFalse(seen.get().contains("sk-secret-999999"));
        assertFalse(seen.get().contains("13812345678"));
        assertTrue(seen.get().contains("[API_KEY_REDACTED]"));
        assertTrue(seen.get().contains("[PHONE_REDACTED]"));
    }
}
