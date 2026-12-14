package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.UserMessage;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 02 课（Spring AI 2.0）：最简有状态会话 AgentSession（MessageChatMemoryAdvisor 与生命周期）
 */
@DisplayName("Lesson 02: Spring AI 有状态会话 AgentSession")
class Lesson02StatefulSessionTest {

    @Test
    @DisplayName("2.1 标准 4 步曲：创建 -> prompt -> 读取结果 -> try-with-resources 自动 close")
    void standardSessionLifecycle() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Spring AI 通过 ChatClient + Advisor 链构建模块化 Harness。");

        AgentSession captured;
        try (AgentSession session = AgentSession.builder().model(model).build()) {
            captured = session;
            session.prompt("一句话说明 Spring AI Harness 的特点");

            assertEquals("Spring AI 通过 ChatClient + Advisor 链构建模块化 Harness。", session.getLastAssistantText());
            assertEquals(2, session.messages().size());
        }

        assertThrows(IllegalStateException.class, () -> captured.prompt("关闭后不可再调用"));
    }

    @Test
    @DisplayName("2.2 多轮记忆：MessageChatMemoryAdvisor 自动在连续 prompt() 间保留上下文")
    void multiTurnConversationMemory() {
        AtomicReference<List<String>> secondTurnUsers = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel()
                .enqueueText("好的，我记住你叫小明了。")
                .enqueue(prompt -> {
                    List<String> users = prompt.getInstructions().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).getText())
                            .toList();
                    secondTurnUsers.set(users);
                    return FauxChatModel.textResponse("你刚才告诉我你叫小明。");
                });

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.prompt("我叫小明");
            session.prompt("我叫什么名字？");

            assertEquals("你刚才告诉我你叫小明。", session.getLastAssistantText());
            assertEquals(List.of("我叫小明", "我叫什么名字？"), secondTurnUsers.get());
        }
    }

    @Test
    @DisplayName("2.3 自定义 SystemPrompt 精确注入与双会话 conversationId 隔离")
    void customSystemPromptAndIsolation() {
        String piratePrompt = "你是一位用中文说话的海盗助手，每句话结尾都必须加上 Arrr!";
        AtomicReference<String> seenSystemPrompt = new AtomicReference<>("");

        FauxChatModel modelA = new FauxChatModel().enqueue(prompt -> {
            String sys = prompt.getInstructions().stream()
                    .filter(SystemMessage.class::isInstance)
                    .map(m -> ((SystemMessage) m).getText())
                    .findFirst()
                    .orElse("");
            seenSystemPrompt.set(sys);
            return FauxChatModel.textResponse("收到，船长！Arrr!");
        });
        FauxChatModel modelB = new FauxChatModel().enqueueText("普通回复");

        try (AgentSession sessionA = AgentSession.builder().model(modelA).systemPrompt(piratePrompt).build();
             AgentSession sessionB = AgentSession.builder().model(modelB).build()) {
            sessionA.prompt("报告航向");
            sessionB.prompt("你好");

            assertEquals(piratePrompt, seenSystemPrompt.get());
            assertEquals(2, sessionA.messages().size());
            assertEquals(2, sessionB.messages().size());
        }
    }

    @Test
    @DisplayName("2.4 回归测试（AUD-030）：本轮 prompt 抛异常时，getLastAssistantText 重置为 null 绝不返回上一轮旧答案")
    void lastAssistantTextResetPerPrompt() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("第一轮答案")
                .enqueueFailure(new RuntimeException("upstream error"));

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.prompt("第一轮");
            assertEquals("第一轮答案", session.getLastAssistantText());
            assertThrows(RuntimeException.class, () -> session.prompt("第二轮"));
            assertNull(session.getLastAssistantText());
        }
    }
}
