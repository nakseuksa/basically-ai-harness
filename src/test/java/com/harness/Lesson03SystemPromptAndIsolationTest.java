package com.harness;

import com.harness.agent.AgentSession;
import com.harness.agent.BrowserTools;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.model.tool.ToolCallingChatOptions;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 3 课：系统提示词控制与工具白名单隔离
 */
@DisplayName("Lesson 03: 系统提示词与 ToolCallback 白名单隔离")
class Lesson03SystemPromptAndIsolationTest {

    static class PingTool {
        @Tool(name = "ping", description = "检查服务是否存活")
        public String ping() {
            return "pong";
        }
    }

    @Test
    @DisplayName("3.1 验证模型收到的 SystemMessage 与自定义 systemPrompt 完全一致")
    void customSystemPromptVerification() {
        String piratePrompt = "你是一位用中文说话的海盗助手，每句话结尾都必须加上 Arrr!";
        AtomicReference<String> seenSystemPrompt = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueue(prompt -> {
                    String sys = prompt.getInstructions().stream()
                            .filter(SystemMessage.class::isInstance)
                            .map(m -> ((SystemMessage) m).getText())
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
    @DisplayName("3.2 工具隔离：仅通过 defaultToolCallbacks 暴露显式允许的工具")
    void explicitToolCallbackIsolation() {
        AtomicReference<List<String>> declaredTools = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel()
                .enqueue(prompt -> {
                    if (prompt.getOptions() instanceof ToolCallingChatOptions opts) {
                        declaredTools.set(opts.getToolCallbacks().stream()
                                .map(cb -> cb.getToolDefinition().name())
                                .toList());
                    }
                    return FauxChatModel.textResponse("工具列表检查完毕。");
                });

        List<ToolCallback> onlyPing = List.of(ToolCallbacks.from(new PingTool()));

        try (AgentSession session = AgentSession.builder()
                .model(model)
                .tools(onlyPing)
                .build()) {
            session.prompt("你有哪些工具？");
            assertEquals(List.of("ping"), declaredTools.get());
            assertEquals(List.of("ping"), session.getActiveToolNames());
        }

        List<String> browserToolNames = BrowserTools.create(new MockBrowserSession()).stream()
                .map(cb -> cb.getToolDefinition().name())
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
