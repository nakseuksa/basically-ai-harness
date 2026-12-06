package com.harness;

import com.harness.eval.Dataset;
import com.harness.eval.EvalModel;
import com.harness.eval.EvalRunner;
import com.harness.eval.Scorers;
import com.harness.support.FauxChatModel;
import dev.langchain4j.data.message.SystemMessage;
import dev.langchain4j.data.message.UserMessage;
import dev.langchain4j.model.chat.request.ChatRequest;
import dev.langchain4j.model.chat.response.ChatResponse;
import dev.langchain4j.model.output.FinishReason;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 1 课：认识 LangChain4j ChatModel 统一模型接口与 Eval Harness
 *
 * - LangChain4j 将所有厂商模型统一抽象为 `ChatModel`（`chat(ChatRequest) -> ChatResponse`）。
 * - 生产环境用 `ModelFactory.openRouter("openai/gpt-4o-mini")`；
 * - 学习与单测用 `FauxChatModel`：零 API Key、零网络请求、100% 可复现！
 */
@DisplayName("Lesson 01: LangChain4j ChatModel 与 Eval Harness")
class Lesson01ModelBasicsTest {

    @Test
    @DisplayName("1.1 使用 ChatRequest + ChatModel 完成一次基础调用")
    void basicChatCall() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("你好，我是 Java 21 + LangChain4j！");

        ChatRequest request = ChatRequest.builder()
                .messages(
                        SystemMessage.from("请用中文简短回答。"),
                        UserMessage.from("打个招呼吧")
                )
                .build();

        ChatResponse response = model.chat(request);

        assertEquals(FinishReason.STOP, response.finishReason());
        assertEquals("你好，我是 Java 21 + LangChain4j！", response.aiMessage().text());
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("1.2 实战对接：用 LangChain4j 驱动 Eval Harness（含陷阱检测与数字归一化）")
    void evalHarnessWithTrapDetection() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Canberra")
                .enqueueText("Rio de Janeiro") // 故意触发第 2 题幻觉陷阱（正确答案 Brasília）
                .enqueueText("Canada")
                .enqueueText("Three")          // Scorers 会将英文 "Three" 归一化为 "3"
                .enqueueText("8")
                .enqueueText("2")
                .enqueueText("India")
                .enqueueText("raise");

        EvalRunner.EvalRun run = EvalRunner.runEval(
                Dataset.CASES,
                "faux/demo-model",
                model,
                Scorers::contains
        );

        assertEquals(8, run.total());
        assertEquals(7, run.passed());
        assertEquals(1, run.trapCount());

        // 单次调用封装
        model.enqueueText("  42  ");
        assertEquals("42", EvalModel.callModel(model, "6 * 7 = ?"));
    }
}
