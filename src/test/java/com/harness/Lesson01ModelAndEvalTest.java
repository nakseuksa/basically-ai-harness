package com.harness;

import com.harness.agent.ModelFactory;
import com.harness.eval.Dataset;
import com.harness.eval.EvalModel;
import com.harness.eval.EvalRunner;
import com.harness.eval.Scorers;
import com.harness.support.FauxChatModel;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.client.ChatClient;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 01 课：Spring AI 2.0 统一模型接口（ChatModel / ChatClient）与 Eval Harness
 */
@DisplayName("Lesson 01: Spring AI ChatModel 与 Eval Harness")
class Lesson01ModelAndEvalTest {

    @Test
    @DisplayName("1.1 使用 Spring AI ChatClient + FauxChatModel 完成确定性离线调用")
    void basicChatClientCall() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Harness 是模型权重之外的一切工程底座。");

        String reply = ChatClient.create(model)
                .prompt()
                .system("请用一句话简短回答。")
                .user("什么是 AI Harness？")
                .call()
                .content();

        assertEquals("Harness 是模型权重之外的一切工程底座。", reply);
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("1.2 多端点配置解析：支持 DeepSeek / 本地 Ollama / OpenRouter 自动路由")
    void multiEndpointResolution() {
        ModelFactory.EndpointConfig ollama = ModelFactory.resolveEndpoint(
                Map.of("OPENAI_BASE_URL", "http://localhost:11434/v1")::get
        );
        assertEquals("http://localhost:11434/v1", ollama.baseUrl());
        assertEquals("local-no-key", ollama.apiKey());

        ModelFactory.EndpointConfig deepSeek = ModelFactory.resolveEndpoint(
                Map.of("OPENAI_BASE_URL", "https://api.deepseek.com/v1", "OPENAI_API_KEY", "sk-ds")::get
        );
        assertEquals("https://api.deepseek.com/v1", deepSeek.baseUrl());

        ModelFactory.EndpointConfig openRouter = ModelFactory.resolveEndpoint(
                Map.of("OPENROUTER_API_KEY", "sk-or")::get
        );
        assertEquals(ModelFactory.OPENROUTER_BASE_URL, openRouter.baseUrl());

        assertThrows(IllegalStateException.class, () -> ModelFactory.resolveEndpoint(
                Map.of("OPENAI_BASE_URL", "https://api.deepseek.com/v1")::get
        ));
        assertThrows(IllegalStateException.class, () -> ModelFactory.resolveEndpoint(k -> null));
    }

    @Test
    @DisplayName("1.3 Eval Harness 实战：幻觉陷阱检测与英文数字词归一化打分")
    void evalHarnessWithTrapDetection() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Canberra")
                .enqueueText("Rio de Janeiro")
                .enqueueText("Canada")
                .enqueueText("Three")
                .enqueueText("8")
                .enqueueText("2")
                .enqueueText("India")
                .enqueueText("raise");

        EvalRunner.EvalRun run = EvalRunner.runEval(
                Dataset.CASES,
                "faux/spring-ai-model",
                model,
                Scorers::contains
        );

        assertEquals(8, run.total());
        assertEquals(7, run.passed());
        assertEquals(1, run.trapCount());
        assertEquals(1.0, Scorers.exactMatch("  Three ", "3"));
        assertEquals(1.0, Scorers.exactMatch("twenty", "20"));
        assertEquals(0.5, Scorers.keywords("Spring AI Harness", List.of("spring", "python")));
        assertEquals(0.0, Scorers.contains("12", "2"));
        assertEquals(0.0, Scorers.contains("13", "3"));

        FauxChatModel trapModel = new FauxChatModel().enqueueText("one").enqueueText("13");
        EvalRunner.EvalRun boundaryRun = EvalRunner.runEval(
                List.of(
                        new com.harness.eval.TestCase("t1", "q", "3", "1", "bio"),
                        new com.harness.eval.TestCase("t2", "q", "3", "1", "bio")
                ),
                "faux/trap",
                trapModel,
                Scorers::contains
        );
        assertTrue(boundaryRun.results().get(0).fellForTrap());
        assertFalse(boundaryRun.results().get(1).passed());
        assertFalse(boundaryRun.results().get(1).fellForTrap());

        model.enqueueText("  42  ");
        assertEquals("42", EvalModel.callModel(model, "6 * 7 = ?"));
    }
}
