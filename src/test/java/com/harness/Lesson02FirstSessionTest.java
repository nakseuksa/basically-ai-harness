package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.UserMessage;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 2 课：你的第一个 Spring AI AgentSession（MessageChatMemoryAdvisor 多轮记忆）
 *
 * `AgentSession` 内部挂载了 Spring AI 官方的 `MessageChatMemoryAdvisor` + `MessageWindowChatMemory`
 * （位于 `ToolCallingAdvisor` 外层），连续调用 `session.prompt(...)` 会自动携带历史消息。
 */
@DisplayName("Lesson 02: 第一个 Spring AI AgentSession 与多轮记忆")
class Lesson02FirstSessionTest {

    @Test
    @DisplayName("2.1 标准 4 步曲：创建 -> prompt -> 读取结果 -> 自动 close")
    void standardSessionLifecycle() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Agent Harness 是模型权重之外的一切基础设施。");

        try (AgentSession session = AgentSession.builder().model(model).build()) {
            session.prompt("一句话解释什么是 Agent Harness？");

            assertEquals("Agent Harness 是模型权重之外的一切基础设施。", session.getLastAssistantText());
            assertTrue(session.getActiveToolNames().isEmpty());
            assertEquals(2, session.messages().size());
        }
    }

    @Test
    @DisplayName("2.2 多轮记忆：MessageChatMemoryAdvisor 自动在连续 prompt() 间保留对话历史")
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
            assertEquals("好的，我记住你叫小明了。", session.getLastAssistantText());

            session.prompt("我叫什么名字？");
            assertEquals("你刚才告诉我你叫小明。", session.getLastAssistantText());

            assertEquals(List.of("我叫小明", "我叫什么名字？"), secondTurnUsers.get());
        }
    }
}
