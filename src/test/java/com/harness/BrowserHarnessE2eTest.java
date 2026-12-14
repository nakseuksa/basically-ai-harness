package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.agent.BrowserSession;
import com.harness.support.FauxChatModel;
import com.harness.web.LocalHnServer;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * AUD-009 真实浏览器端到端联调测试（Headless Chromium/Chrome × LocalHnServer）：
 * 默认 `./gradlew test` 跳过以保持秒级离线速度；运行 `./gradlew e2eTest` 即可执行真实浏览器全链路验收。
 */
@Tag("e2e")
@DisplayName("E2E: 真实 Headless Playwright 浏览器 × LocalHnServer 全链路联调")
class BrowserHarnessE2eTest {

    @Test
    @DisplayName("真实浏览器访问 LocalHnServer -> 解析故事列表 -> 点击 102 触发 302 登录 -> 自动登录并回放投票 -> 服务端状态确认已投")
    void realHeadlessBrowserUpvotesThroughAutoLogin() throws Exception {
        try (LocalHnServer server = new LocalHnServer()) {
            assertFalse(server.isVoted("102"));

            FauxChatModel model = new FauxChatModel()
                    .enqueueToolCalls(toolCall("browser_navigate", "{\"url\":\"" + server.baseUrl() + "\"}"))
                    .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                    .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id='up_102']\"}"))
                    .enqueueToolCalls(toolCall("browser_has_class", "{\"selector\":\"a[id='up_102']\",\"className\":\"nosee\"}"))
                    .enqueueText("已成功为文章 102 点赞并通过状态确认。");

            AgentHarness.HarnessResult result = AgentHarness.runHarness(
                    "Upvote story 102 on " + server.baseUrl(),
                    "faux/e2e-driver",
                    model,
                    AgentHarness.HarnessOptions.builder()
                            .browserFactory(() -> new BrowserSession(true))
                            .autoLogin(new AgentHarness.LoginCredentials(LocalHnServer.DEMO_USER, LocalHnServer.DEMO_PASS))
                            .verify(exec -> {
                                AgentHarness.VerifyResult traceVerify = AgentHarness.verifySuccessfulUpvote(exec);
                                if (!traceVerify.passed()) {
                                    return traceVerify;
                                }
                                return server.isVoted("102")
                                        ? new AgentHarness.VerifyResult(true, "E2E verified: server.isVoted(102)==true & " + traceVerify.reason())
                                        : new AgentHarness.VerifyResult(false, "Trace passed but LocalHnServer did not record vote for 102");
                            })
                            .maxAttempts(1)
                            .build()
            );

            assertTrue(server.isVoted("102"), "LocalHnServer 服务端必须真实记录 102 已投票");
            assertNotNull(result.verification());
            assertTrue(result.verification().passed(), "端到端验证必须通过: " + result.verification().reason());

            // 确认第 3 轮的 trace 顺序为 [browser_click, harness_auto_login]
            var clickTurnEvents = result.trace().get(2).toolEvents();
            assertEquals(2, clickTurnEvents.size());
            assertEquals("browser_click", clickTurnEvents.get(0).tool());
            assertEquals("harness_auto_login", clickTurnEvents.get(1).tool());
            assertFalse(clickTurnEvents.get(1).isError());

            // 确认浏览器在登录后 DOM 中 up_102 已带上 nosee
            String hasClassResult = result.trace().get(3).toolEvents().get(0).result();
            assertTrue(hasClassResult.contains("has class \"nosee\""), "实际结果: " + hasClassResult);
            assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
        }
    }
}
