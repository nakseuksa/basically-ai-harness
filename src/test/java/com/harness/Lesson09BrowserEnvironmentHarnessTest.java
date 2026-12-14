package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import com.harness.web.LocalHnServer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 09 课：浏览器环境托管（try-with-resources）与内置本地 Web 靶场（LocalHnServer）
 */
@DisplayName("Lesson 09: 浏览器环境托管与本地 Web 靶场")
class Lesson09BrowserEnvironmentHarnessTest {

    @Test
    @DisplayName("9.1 端到端成功路径：打开浏览器 -> 多步浏览器工具 -> 点赞成功提前刹停 -> 自动关闭浏览器")
    void browserHarnessEndToEndSuccess() {
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_navigate", "{\"url\":\"https://news.ycombinator.com\"}"))
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"))
                .enqueueText("不应被调用的冗余轮次");

        MockBrowserSession mockBrowser = new MockBrowserSession();

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "给 HN 排名最高且未点赞的文章点赞",
                "faux/agent",
                model,
                AgentHarness.HarnessOptions.builder()
                        .browserFactory(() -> mockBrowser)
                        .disableAutoLogin()
                        .build()
        );

        assertTrue(mockBrowser.opened);
        assertTrue(mockBrowser.closed);
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertTrue(result.answer().contains("Show HN: Java LangChain4j Harness"));
        assertEquals(3, model.callCount());
    }

    @Test
    @DisplayName("9.2 自动登录恢复：点击点赞触发 /login 重定向时，Harness 通过扩展自动填表登录")
    void autoLoginExtensionRecoversFromRedirect() {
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
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertTrue(mockBrowser.closed);
    }

    @Test
    @DisplayName("9.3 try-with-resources 资源安全：模型抛出致命异常时，浏览器也必然被关闭")
    void browserClosedEvenOnFatalException() {
        FauxChatModel model = new FauxChatModel()
                .enqueueFailure(new RuntimeException("Simulated 401 auth failure"));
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

        assertTrue(thrown.getMessage().contains("Simulated 401"));
        assertTrue(mockBrowser.opened);
        assertTrue(mockBrowser.closed);
    }

    @Test
    @DisplayName("9.4 内置本地 Web 靶场 LocalHnServer 真实 HTTP 验证：首页 DOM、未登录 302 跳转、Cookie 登录与点赞翻转")
    void localHnServerRealHttpFlow() throws Exception {
        try (LocalHnServer server = new LocalHnServer()) {
            HttpClient client = HttpClient.newBuilder()
                    .followRedirects(HttpClient.Redirect.NEVER)
                    .build();

            // 1. 首页包含 .nosee 不可见样式、已投第 1 篇与未投第 2 篇（id=102）
            HttpResponse<String> home = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + "/")).GET().build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertEquals(200, home.statusCode());
            assertTrue(home.body().contains(".nosee { visibility: hidden;"));
            assertTrue(home.body().contains("id=\"up_101\" class=\"votearrow nosee\""));
            assertTrue(home.body().contains("id=\"up_102\" class=\"votearrow\""));
            assertFalse(server.isVoted("102"));

            // 未知路径必须返回 404，无效 story id 返回 400
            HttpResponse<String> notFound = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + "/favicon.ico")).GET().build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertEquals(404, notFound.statusCode());
            HttpResponse<String> badVote = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + "/vote?id=999999"))
                            .header("Cookie", "hn_auth=ok")
                            .GET().build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertEquals(400, badVote.statusCode());
            assertFalse(server.isVoted("999999"));

            // 2. 未登录直接点赞 102 -> 返回 302 跳转到 /login?goto=vote&id=102
            HttpResponse<String> unauthVote = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + "/vote?id=102")).GET().build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertEquals(302, unauthVote.statusCode());
            String loginRedirect = unauthVote.headers().firstValue("Location").orElse("");
            assertEquals("/login?goto=vote&id=102", loginRedirect);

            // 3. GET /login 表单保留隐藏字段 goto=vote 与 id=102，POST 登录后自动回放投票
            HttpResponse<String> loginPage = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + loginRedirect)).GET().build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertTrue(loginPage.body().contains("name=\"goto\" value=\"vote\""));
            assertTrue(loginPage.body().contains("name=\"id\" value=\"102\""));

            HttpResponse<String> loginRes = client.send(
                    HttpRequest.newBuilder(URI.create(server.baseUrl() + "/login"))
                            .header("Content-Type", "application/x-www-form-urlencoded")
                            .POST(HttpRequest.BodyPublishers.ofString("acct=demo&pw=harness&goto=vote&id=102"))
                            .build(),
                    HttpResponse.BodyHandlers.ofString()
            );
            assertEquals(302, loginRes.statusCode());
            assertEquals("/news", loginRes.headers().firstValue("Location").orElse(""));
            assertTrue(loginRes.headers().firstValue("Set-Cookie").orElse("").contains("hn_auth=ok"));
            assertTrue(server.isVoted("102"), "登录后必须回放被拦截的 102 投票，绝不静默丢票");
        }
    }

    @Test
    @DisplayName("9.5 回归测试（AUD-011 & AUD-014）：自动登录严格限制可信域名与精确路径，且 Trace 时序正确")
    void autoLoginAllowlistAndTraceOrdering() {
        // AUD-011 域名与路径白名单校验
        assertTrue(AgentHarness.isAllowedLoginUrl("http://127.0.0.1:8080/login?goto=vote&id=102"));
        assertTrue(AgentHarness.isAllowedLoginUrl("https://news.ycombinator.com/login"));
        assertFalse(AgentHarness.isAllowedLoginUrl("https://evil.com/login"));
        assertFalse(AgentHarness.isAllowedLoginUrl("https://evil.com/?q=vote"));
        assertFalse(AgentHarness.isAllowedLoginUrl("http://127.0.0.1:8080/blog/how-to-vote"));

        // AUD-014 Trace 中触发点击必须排在 harness_auto_login 之前
        MockBrowserSession mockBrowser = new MockBrowserSession();
        mockBrowser.redirectNextClickToLogin = true;
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id='up_102']\"}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id='up_102']\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞 102",
                "faux/order",
                model,
                AgentHarness.HarnessOptions.builder()
                        .browserFactory(() -> mockBrowser)
                        .autoLogin(new AgentHarness.LoginCredentials("demo", "harness"))
                        .build()
        );

        var iter1Events = result.trace().get(0).toolEvents();
        assertEquals(2, iter1Events.size());
        assertEquals("browser_click", iter1Events.get(0).tool());
        assertEquals("harness_auto_login", iter1Events.get(1).tool());
    }
}
