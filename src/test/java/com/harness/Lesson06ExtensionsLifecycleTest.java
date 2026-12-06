package com.harness;

import com.harness.agent.AgentLoop;
import com.harness.agent.ToolInterceptor;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.chat.prompt.Prompt;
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
 * 第 6 课：Spring AI 扩展切面（ToolInterceptor + CallAdvisor）
 *
 *   1. `ToolInterceptor.beforeToolCall`  ：权限门禁，拦截危险 SQL 且真正阻止底层工具执行。
 *   2. `ToolInterceptor.afterToolResult` ：敏感信息脱敏，密钥绝不进入模型上下文。
 *   3. `ContextManager.trimAdvisor`      ：内层 Spring AI `CallAdvisor`，每次请求 LLM 前动态裁剪上下文。
 */
@DisplayName("Lesson 06: Spring AI CallAdvisor 与 ToolInterceptor 拦截")
class Lesson06ExtensionsLifecycleTest {

    static class SqlTool {
        final List<String> executed = new ArrayList<>();

        @Tool(name = "run_sql", description = "执行 SQL 语句")
        public String runSql(@ToolParam(description = "SQL") String sql) {
            executed.add(sql);
            return "OK: " + sql;
        }
    }

    static class ConfigTool {
        @Tool(name = "read_config", description = "读取应用配置")
        public String readConfig() {
            return "host=api.example.com api_key=sk-secret-999999";
        }
    }

    static class StepTool {
        @Tool(name = "step", description = "执行一步操作")
        public String step(@ToolParam(description = "步骤编号") int n) {
            return "step " + n + " ok";
        }
    }

    @Test
    @DisplayName("6.1 beforeToolCall：只读 SQL 门禁拦截 DROP TABLE 且绝不执行底层方法")
    void beforeToolCallPermissionGate() {
        SqlTool sqlTool = new SqlTool();
        Pattern dangerous = Pattern.compile("(?i)\\b(DROP|DELETE|TRUNCATE)\\b");

        ToolInterceptor readOnlySqlGate = new ToolInterceptor() {
            @Override
            public Decision beforeToolCall(String toolName, String arguments) {
                if ("run_sql".equals(toolName) && dangerous.matcher(arguments).find()) {
                    return Decision.block("策略拒绝：只读环境禁止执行 DROP/DELETE/TRUNCATE");
                }
                return Decision.allow();
            }
        };

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"DROP TABLE users\"}"))
                .enqueueToolCalls(toolCall("run_sql", "{\"sql\":\"SELECT count(*) FROM users\"}"))
                .enqueueText("已改用只读查询统计用户数。");

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "检查用户表",
                List.of(ToolCallbacks.from(sqlTool)),
                AgentLoop.LoopOptions.builder()
                        .toolInterceptors(List.of(readOnlySqlGate))
                        .build()
        );

        assertEquals(List.of("SELECT count(*) FROM users"), sqlTool.executed);
        assertTrue(result.trace().get(0).toolEvents().get(0).result().contains("策略拒绝"));
        assertEquals("已改用只读查询统计用户数。", result.answer());
    }

    @Test
    @DisplayName("6.2 afterToolResult：工具输出进入 LLM 上下文前自动脱敏密钥")
    void afterToolResultRedaction() {
        ToolInterceptor secretRedactor = new ToolInterceptor() {
            @Override
            public String afterToolResult(String toolName, String arguments, String result) {
                return result.replaceAll("sk-[a-zA-Z0-9-]+", "[REDACTED]");
            }
        };

        AtomicReference<String> seenByModel = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("read_config", "{}"))
                .enqueue(prompt -> {
                    String text = prompt.getInstructions().stream()
                            .filter(ToolResponseMessage.class::isInstance)
                            .flatMap(m -> ((ToolResponseMessage) m).getResponses().stream())
                            .map(ToolResponseMessage.ToolResponse::responseData)
                            .findFirst()
                            .orElse("");
                    seenByModel.set(text);
                    return FauxChatModel.textResponse("配置中的主机是 api.example.com。");
                });

        AgentLoop.run(
                model,
                "读取配置",
                List.of(ToolCallbacks.from(new ConfigTool())),
                AgentLoop.LoopOptions.builder()
                        .toolInterceptors(List.of(secretRedactor))
                        .build()
        );

        assertFalse(seenByModel.get().contains("sk-secret-999999"));
        assertTrue(seenByModel.get().contains("[REDACTED]"));
    }

    @Test
    @DisplayName("6.3 ContextTrimAdvisor：内层 CallAdvisor 在每次调模型前自动裁剪超长历史")
    void contextTrimAdvisorWorksInsideToolLoop() {
        List<Integer> observedNonSystemCounts = new ArrayList<>();

        FauxChatModel model = new FauxChatModel()
                .enqueue(prompt -> {
                    observedNonSystemCounts.add(countNonSystem(prompt));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":1}"));
                })
                .enqueue(prompt -> {
                    observedNonSystemCounts.add(countNonSystem(prompt));
                    return FauxChatModel.toolCallResponse(toolCall("step", "{\"n\":2}"));
                })
                .enqueue(prompt -> {
                    observedNonSystemCounts.add(countNonSystem(prompt));
                    return FauxChatModel.textResponse("全部步骤完成");
                });

        AgentLoop.LoopResult result = AgentLoop.run(
                model,
                "执行多步任务",
                List.of(ToolCallbacks.from(new StepTool())),
                AgentLoop.LoopOptions.builder()
                        .maxContextMessages(3)
                        .build()
        );

        assertTrue(observedNonSystemCounts.get(2) <= 3);
        assertTrue(result.trace().stream().anyMatch(AgentLoop.LoopIteration::contextTrimmed));
        assertEquals("全部步骤完成", result.answer());
    }

    private static int countNonSystem(Prompt prompt) {
        return (int) prompt.getInstructions().stream()
                .filter(m -> !(m instanceof SystemMessage))
                .count();
    }
}
