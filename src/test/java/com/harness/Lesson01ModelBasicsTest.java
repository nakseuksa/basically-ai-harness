package com.harness;

import com.harness.eval.Dataset;
import com.harness.eval.EvalModel;
import com.harness.eval.EvalRunner;
import com.harness.eval.Scorers;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.ChatClient;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 1 课：认识 Spring AI 2.0 的 ChatModel / ChatClient 与 Eval Harness
 *
 * - `ChatModel` 是底层统一模型抽象；`ChatClient` 是面向开发者的流畅 API 入口。
 * - 生产环境通过 `ModelFactory.openRouter("openai/gpt-4o-mini")` 构造 `OpenAiChatModel`；
 * - 学习与测试用 `FauxChatModel`：零 API Key、零网络请求、100% 可复现。
 */
@DisplayName("Lesson 01: Spring AI ChatClient 与 Eval Harness")
class Lesson01ModelBasicsTest {

    @Test
    @DisplayName("1.1 使用 ChatClient.create(model).prompt() 完成一次基础调用")
    void basicChatClientCall() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("你好，我是 Java 21 + Spring AI 2.0！");

        String reply = ChatClient.create(model)
                .prompt()
                .system("请用中文简短回答。")
                .user("打个招呼吧")
                .call()
                .content();

        assertEquals("你好，我是 Java 21 + Spring AI 2.0！", reply);
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("1.2 实战对接：用 Spring AI 驱动 Eval Harness（含陷阱检测与数字归一化）")
    void evalHarnessWithTrapDetection() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Canberra")
                .enqueueText("Rio de Janeiro") // 幻觉陷阱（正确答案 Brasília）
                .enqueueText("Canada")
                .enqueueText("Three")          // 归一化为 "3"
                .enqueueText("8")
                .enqueueText("2")
                .enqueueText("India")
                .enqueueText("raise");

        EvalRunner.EvalRun run = EvalRunner.runEval(
                Dataset.CASES,
                "faux/spring-ai-demo",
                model,
                Scorers::contains
        );

        assertEquals(8, run.total());
        assertEquals(7, run.passed());
        assertEquals(1, run.trapCount());

        model.enqueueText("  42  ");
        assertEquals("42", EvalModel.callModel(model, "6 * 7 = ?"));
    }
}
