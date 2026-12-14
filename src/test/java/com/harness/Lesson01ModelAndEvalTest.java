package com.harness;

import com.harness.agent.ModelFactory;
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

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 01 课：统一模型接口（ChatModel）与 Eval Harness（幻觉陷阱评测）
 *
 * 为什么学 Harness 要从 Eval 开始？
 *   1. 没有确定性替身（FauxChatModel），你无法在本地零成本测试任何 Agent 逻辑。
 *   2. 没有评测标尺（Dataset + Scorers + EvalRunner），你改了 Prompt 或换了模型根本不知道是变好了还是变差了。
 */
@DisplayName("Lesson 01: 统一模型接口与 Eval Harness")
class Lesson01ModelAndEvalTest {

    @Test
    @DisplayName("1.1 使用 LangChain4j ChatModel 完成一次确定性离线调用")
    void basicChatModelCall() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Harness 是模型权重之外的一切工程底座。");

        ChatRequest request = ChatRequest.builder()
                .messages(
                        SystemMessage.from("请用一句话简短回答。"),
                        UserMessage.from("什么是 AI Harness？")
                )
                .build();

        ChatResponse response = model.chat(request);

        assertEquals(FinishReason.STOP, response.finishReason());
        assertEquals("Harness 是模型权重之外的一切工程底座。", response.aiMessage().text());
        assertEquals(1, model.callCount());
    }

    @Test
    @DisplayName("1.2 多端点配置解析：支持 DeepSeek / 本地 Ollama / OpenRouter 自动路由")
    void multiEndpointResolution() {
        // 场景 A：本地 Ollama（只配 OPENAI_BASE_URL，无需 API Key）
        Map<String, String> ollamaEnv = Map.of("OPENAI_BASE_URL", "http://localhost:11434/v1");
        ModelFactory.EndpointConfig ollama = ModelFactory.resolveEndpoint(ollamaEnv::get);
        assertEquals("http://localhost:11434/v1", ollama.baseUrl());
        assertEquals("local-no-key", ollama.apiKey());
        assertEquals("local-openai-compatible", ollama.providerLabel());

        // 场景 B：OpenAI 协议兼容云服务（如 DeepSeek）
        Map<String, String> deepSeekEnv = Map.of(
                "OPENAI_BASE_URL", "https://api.deepseek.com/v1",
                "OPENAI_API_KEY", "sk-demo-deepseek"
        );
        ModelFactory.EndpointConfig deepSeek = ModelFactory.resolveEndpoint(deepSeekEnv::get);
        assertEquals("https://api.deepseek.com/v1", deepSeek.baseUrl());
        assertEquals("sk-demo-deepseek", deepSeek.apiKey());

        // 场景 C：回退到 OpenRouter
        Map<String, String> openRouterEnv = Map.of("OPENROUTER_API_KEY", "sk-or-demo");
        ModelFactory.EndpointConfig openRouter = ModelFactory.resolveEndpoint(openRouterEnv::get);
        assertEquals(ModelFactory.OPENROUTER_BASE_URL, openRouter.baseUrl());
        assertEquals("openrouter", openRouter.providerLabel());

        // 场景 D：远端 OPENAI_BASE_URL 未设置 OPENAI_API_KEY 时立即 fail-fast（绝不发送 local-no-key 给远端）
        Map<String, String> remoteNoKeyEnv = Map.of("OPENAI_BASE_URL", "https://api.deepseek.com/v1");
        assertThrows(IllegalStateException.class, () -> ModelFactory.resolveEndpoint(remoteNoKeyEnv::get));

        // 场景 E：全部未配置时抛出清晰错误提示
        assertThrows(IllegalStateException.class, () -> ModelFactory.resolveEndpoint(k -> null));
    }

    @Test
    @DisplayName("1.3 Eval Harness 实战：幻觉陷阱检测与英文数字词归一化打分")
    void evalHarnessWithTrapDetection() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("Canberra")
                .enqueueText("Rio de Janeiro") // 故意踩中第 2 题常见幻觉陷阱（正确答案 Brasília）
                .enqueueText("Canada")
                .enqueueText("Three")          // Scorers 会将 "Three" 归一化为 "3"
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
        assertTrue(run.results().get(1).fellForTrap());

        // 校验 Scorers 的精确匹配、包含匹配与关键词覆盖率
        assertEquals(1.0, Scorers.exactMatch("  Three ", "3"));
        assertEquals(1.0, Scorers.exactMatch("twenty", "20"));
        assertEquals(0.5, Scorers.keywords("Java 21 Harness", List.of("java", "python")));

        // 边界感知回归：12 不应误判为包含 2；13 不应同时命中 expected="3" 与 trap="1"
        assertEquals(0.0, Scorers.contains("12", "2"));
        assertEquals(0.0, Scorers.contains("13", "3"));
        assertEquals(1.0, Scorers.contains("An octopus has 3 hearts.", "3"));

        // 陷阱检测需先归一化英文数字词且做边界匹配
        FauxChatModel trapModel = new FauxChatModel()
                .enqueueText("one") // 英文词 "one" 归一化为 "1"，应精准抓捕 trap="1"
                .enqueueText("13"); // "13" 既不算答对 "3"，也不算中了陷阱 "1"
        List<com.harness.eval.TestCase> boundaryCases = List.of(
                new com.harness.eval.TestCase("t1", "How many hearts?", "3", "1", "bio"),
                new com.harness.eval.TestCase("t2", "How many hearts?", "3", "1", "bio")
        );
        EvalRunner.EvalRun boundaryRun = EvalRunner.runEval(boundaryCases, "faux/trap", trapModel, Scorers::contains);
        assertFalse(boundaryRun.results().get(0).passed());
        assertTrue(boundaryRun.results().get(0).fellForTrap());
        assertFalse(boundaryRun.results().get(1).passed());
        assertFalse(boundaryRun.results().get(1).fellForTrap());

        // 单次调用封装自动 trim
        model.enqueueText("  42  ");
        assertEquals("42", EvalModel.callModel(model, "6 * 7 = ?"));
    }
}
