package com.harness;

import com.harness.agent.AgentSession;
import com.harness.agent.BrowserTools;
import com.harness.agent.ToolDefinition;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.data.message.SystemMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 3 课：系统提示词控制与工具白名单隔离
 *
 * 好的 Harness 绝不把多余的隐式能力泄漏给模型：
 *   - 显式指定 `systemPrompt(...)`
 *   - 显式传入 `tools(...)` —— 模型只能看到你声明的 ToolSpecification
 */
@DisplayName("Lesson 03: 系统提示词与工具隔离")
class Lesson03SystemPromptAndIsolationTest {

    static class PingTool {
        @Tool(name = "ping", value = "检查服务是否存活")
        public String ping() {
            return "pong";
        }
    }

    @Test
    @DisplayName("3.1 验证模型真实收到的 SystemMessage 与自定义提示词完全一致")
    void customSystemPromptVerification() {
        String piratePrompt = "你是一位用中文说话的海盗助手，每句话结尾都必须加上 Arrr!";
        AtomicReference<String> seenSystemPrompt = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueue(req -> {
                    String sys = req.messages().stream()
                            .filter(SystemMessage.class::isInstance)
                            .map(m -> ((SystemMessage) m).text())
                            .findFirst()
                            .orElse("");
                    seenSystemPrompt.set(sys);
                    return FauxChatModel.textResponse("收到，船长！Arrr!");
                });

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .systemPrompt(piratePrompt)
                .build()) {
            session.prompt("报告航向");
            assertEquals(piratePrompt, seenSystemPrompt.get());
            assertEquals("收到，船长！Arrr!", session.getLastAssistantText());
        }
    }

    @Test
    @DisplayName("3.2 工具隔离：只向模型声明显式传入的 ToolSpecification")
    void explicitToolAllowlistIsolation() {
        AtomicReference<List<String>> declaredTools = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel()
                .enqueue(req -> {
                    List<String> names = req.toolSpecifications().stream()
                            .map(ToolSpecification::name)
                            .toList();
                    declaredTools.set(names);
                    return FauxChatModel.textResponse("工具检查完毕。");
                });

        List<ToolDefinition> onlyPing = ToolDefinition.fromAnnotated(new PingTool());

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(onlyPing)
                .build()) {
            session.prompt("你有哪些工具？");
            assertEquals(List.of("ping"), declaredTools.get());
            assertEquals(List.of("ping"), session.getActiveToolNames());
        }

        // 同时验证 BrowserTools 恰好声明了 7 个浏览器工具
        List<String> browserToolNames = BrowserTools.create(new MockBrowserSession()).stream()
                .map(ToolDefinition::name)
                .sorted()
                .toList();
        assertEquals(List.of(
                "browser_click",
                "browser_fill",
                "browser_get_stories",
                "browser_get_text",
                "browser_has_class",
                "browser_navigate",
                "browser_url"
        ), browserToolNames);
    }
}
