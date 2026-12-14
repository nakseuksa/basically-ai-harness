package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.UserMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 02 课：最简有状态会话 AgentSession（多轮记忆、系统提示词与会话隔离）
 */
@DisplayName("Lesson 02: 有状态会话 AgentSession 与多轮记忆")
class Lesson02StatefulSessionTest {

    @Test
    @DisplayName("2.1 标准 4 步曲：创建 -> prompt -> 读取结果 -> try-with-resources 自动 close")
    void standardSessionLifecycle() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Agent Harness 是模型权重之外的一切工程基础设施。");

        AgentSession captured;
        try (AgentSession session = AgentSession.builder().model(model).build()) {
            captured = session;
            session.prompt("一句话解释什么是 Agent Harness？");

            assertEquals("Agent Harness 是模型权重之外的一切工程基础设施。", session.getLastAssistantText());
            assertEquals(2, session.messages().size()); // 1 UserMessage + 1 AiMessage
        }

        // 关闭后再调用必须快速失败，避免误用已释放会话
        assertThrows(IllegalStateException.class, () -> captured.prompt("还能继续聊吗？"));
    }

    @Test
    @DisplayName("2.2 多轮记忆：连续 prompt() 自动携带历史对话上下文")
    void multiTurnConversationMemory() {
        AtomicReference<List<String>> secondTurnUsers = new AtomicReference<>(List.of());

        FauxChatModel model = new FauxChatModel()
                .enqueueText("好的，我记住你叫小明了。")
                .enqueue(req -> {
                    List<String> users = req.messages().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).singleText())
                            .toList();
                    secondTurnUsers.set(users);
                    return FauxChatModel.textResponse("你刚才告诉我你叫小明。");
                });

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.prompt("我叫小明");
            session.prompt("我叫什么名字？");

            assertEquals("你刚才告诉我你叫小明。", session.getLastAssistantText());
            assertEquals(List.of("我叫小明", "我叫什么名字？"), secondTurnUsers.get());
            assertEquals(4, session.messages().size());
        }
    }

    @Test
    @DisplayName("2.3 自定义 SystemPrompt 精确注入与双会话状态隔离")
    void customSystemPromptAndSessionIsolation() {
        String piratePrompt = "你是一位用中文说话的海盗助手，每句话结尾都必须加上 Arrr!";
        AtomicReference<String> seenSystemPrompt = new AtomicReference<>("");

        FauxChatModel modelA = new FauxChatModel().enqueue(req -> {
            String sys = req.messages().stream()
                    .filter(SystemMessage.class::isInstance)
                    .map(m -> ((SystemMessage) m).text())
                    .findFirst()
                    .orElse("");
            seenSystemPrompt.set(sys);
            return FauxChatModel.textResponse("收到，船长！Arrr!");
        });
        FauxChatModel modelB = new FauxChatModel().enqueueText("普通助手回复");

        try (AgentSession sessionA = AgentSession.builder().model(modelA).systemPrompt(piratePrompt).build();
             AgentSession sessionB = AgentSession.builder().model(modelB).build()) {
            sessionA.prompt("报告航向");
            sessionB.prompt("你好");

            assertEquals(piratePrompt, seenSystemPrompt.get());
            assertEquals(2, sessionA.messages().size());
            assertEquals(2, sessionB.messages().size());
            assertNotEquals(sessionA.getLastAssistantText(), sessionB.getLastAssistantText());
        }
    }

    @Test
    @DisplayName("2.4 回归测试：本轮 prompt 失败或无文本时，getLastAssistantText 绝不返回上一轮旧答案")
    void lastAssistantTextScopedToCurrentPrompt() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("第一轮答案")
                .enqueueFailure(new RuntimeException("upstream timeout"));

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.prompt("第一轮提问");
            assertEquals("第一轮答案", session.getLastAssistantText());

            assertThrows(RuntimeException.class, () -> session.prompt("第二轮提问"));
            assertNull(session.getLastAssistantText());
        }
    }
}
