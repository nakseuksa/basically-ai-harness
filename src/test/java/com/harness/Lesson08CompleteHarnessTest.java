package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 8 课：完整的 Spring AI 2.0 + Playwright Agent Harness 实战
 */
@DisplayName("Lesson 08: 完整的 Spring AI Agent Harness 实战")
class Lesson08CompleteHarnessTest {

    @Test
    @DisplayName("8.1 端到端成功路径：打开浏览器 -> ToolCallingAdvisor 多步调用 -> Guardrail 提前终止 -> 语义校验通过 -> 关闭浏览器")
    void fullHarnessSuccessPath() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_navigate", "{\"url\":\"https://news.ycombinator.com\"}"))
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"))
                .enqueueText("不应被调用的冗余轮次");

        MockBrowserSession mockBrowser = new MockBrowserSession();

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "给 HN 排名最高且未点赞的文章点赞",
                "faux/spring-ai-agent",
                model,
                AgentHarness.HarnessOptions.builder()
                        .browserFactory(() -> mockBrowser)
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .disableAutoLogin()
                        .build()
        );

        assertTrue(mockBrowser.opened);
        assertTrue(mockBrowser.closed);
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertEquals(1, result.attempts());
        assertNotNull(result.verification());
        assertTrue(result.verification().passed());
        assertTrue(result.answer().contains("Show HN: Spring AI 2.0 Harness"));
        assertEquals(3, model.callCount());
    }

    @Test
    @DisplayName("8.2 护栏 vs 语义校验（核心洞见）：模型跳过工具瞎编 -> Verify 捕获失败 -> 自动开启新浏览器重试成功")
    void verifyCatchesHallucinationAndTriggersRetry() {
        List<MockBrowserSession> createdBrowsers = new ArrayList<>();

        FauxChatModel model = new FauxChatModel()
                .enqueueText("我已经帮你在 Hacker News 上点赞了排名第一的文章！")
                .enqueueToolCalls(toolCall("browser_navigate", "{\"url\":\"https://news.ycombinator.com\"}"))
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "给 HN 文章点赞",
                "faux/retry-model",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(2)
                        .browserFactory(() -> {
                            MockBrowserSession b = new MockBrowserSession();
                            createdBrowsers.add(b);
                            return b;
                        })
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .disableAutoLogin()
                        .build()
        );

        assertEquals(2, result.attempts());
        assertEquals(2, createdBrowsers.size());
        assertTrue(createdBrowsers.get(0).closed);
        assertTrue(createdBrowsers.get(1).closed);
        assertTrue(result.verification().passed());
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
    }

    @Test
    @DisplayName("8.3 自动登录恢复：点击触发登录跳转时，ToolInterceptor.afterToolResult 自动填表登录")
    void autoLoginInterceptorRecoversFromRedirect() {
        MockBrowserSession mockBrowser = new MockBrowserSession();
        mockBrowser.redirectNextClickToLogin = true;

        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞文章",
                "faux/login-model",
                model,
                AgentHarness.HarnessOptions.builder()
                        .browserFactory(() -> mockBrowser)
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .autoLogin(new AgentHarness.LoginCredentials("demo_user", "demo_password"))
                        .build()
        );

        assertEquals(2, mockBrowser.filled.size());
        assertArrayEquals(new String[]{"input[name='acct']", "demo_user"}, mockBrowser.filled.get(0));
        assertArrayEquals(new String[]{"input[name='pw']", "demo_password"}, mockBrowser.filled.get(1));

        boolean sawAutoLogin = result.trace().stream()
                .flatMap(iter -> iter.toolEvents().stream())
                .anyMatch(e -> "harness_auto_login".equals(e.tool()));
        assertTrue(sawAutoLogin);
        assertTrue(result.verification().passed());
        assertTrue(mockBrowser.closed);
    }

    @Test
    @DisplayName("8.4 try-with-resources 资源安全保障：模型抛出致命异常时，浏览器也必然被关闭")
    void browserClosedEvenOnFatalException() {
        FauxChatModel model = new FauxChatModel()
                .enqueueFailure(new RuntimeException("Simulated fatal auth failure (401)"));

        MockBrowserSession mockBrowser = new MockBrowserSession();

        RuntimeException thrown = assertThrows(RuntimeException.class, () ->
                AgentHarness.runHarness(
                        "任意任务",
                        "faux/error-model",
                        model,
                        AgentHarness.HarnessOptions.builder()
                                .browserFactory(() -> mockBrowser)
                                .disableAutoLogin()
                                .build()
                )
        );

        assertTrue(thrown.getMessage().contains("Simulated fatal auth failure"));
        assertTrue(mockBrowser.opened);
        assertTrue(mockBrowser.closed);
    }
}
