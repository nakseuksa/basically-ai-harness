package com.harness;

import com.harness.agent.AgentSession;
import com.harness.support.FauxChatModel;
import dev.langchain4j.data.message.UserMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 2 课：你的第一个 AgentSession（try-with-resources 生命周期与多轮记忆）
 *
 * Java 的 `try-with-resources` 天然适合管理有状态的 `AgentSession`：
 *   1. `AgentSession.builder().model(...).build()`
 *   2. `session.prompt("...")` 驱动一轮或多轮对话
 *   3. `session.getLastAssistantText()` / `session.messages()` 读取结果与历史
 *   4. 退出 `try` 块自动调用 `session.close()` 清理监听器
 */
@DisplayName("Lesson 02: 第一个 AgentSession 与多轮记忆")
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
            assertEquals(2, session.messages().size()); // 1 user + 1 ai
        }
    }

    @Test
    @DisplayName("2.2 多轮对话：连续调用 prompt() 自动保留上下文记忆")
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
            assertEquals("好的，我记住你叫小明了。", session.getLastAssistantText());

            session.prompt("我叫什么名字？");
            assertEquals("你刚才告诉我你叫小明。", session.getLastAssistantText());

            assertEquals(List.of("我叫小明", "我叫什么名字？"), secondTurnUsers.get());
        }
    }
}
