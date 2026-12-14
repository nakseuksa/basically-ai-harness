package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.messages.UserMessage;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 10 课（Spring AI 2.0）：语义校验 Verify 与诊断反馈自愈重试
 */
@DisplayName("Lesson 10: Spring AI 语义校验与诊断反馈自愈重试")
class Lesson10VerifyAndFeedbackRetryTest {

    @Test
    @DisplayName("10.1 护栏 vs 语义校验：模型跳过工具瞎编 -> Verify 抓捕 -> 带诊断反馈重试成功")
    void verifyCatchesHallucinationAndInjectsFeedbackIntoRetry() {
        List<MockBrowserSession> browsers = new ArrayList<>();
        AtomicReference<String> retryPrompt = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                .enqueueText("我已经帮你在 Hacker News 点赞成功了！")
                .enqueue(prompt -> {
                    String userText = prompt.getInstructions().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).getText())
                            .findFirst()
                            .orElse("");
                    retryPrompt.set(userText);
                    return FauxChatModel.toolCallResponse(
                            toolCall("browser_navigate", "{\"url\":\"https://news.ycombinator.com\"}")
                    );
                })
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "给 HN 排名最高且未点赞的文章点赞",
                "faux/spring-retry",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(2)
                        .browserFactory(() -> {
                            MockBrowserSession b = new MockBrowserSession();
                            browsers.add(b);
                            return b;
                        })
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .disableAutoLogin()
                        .build()
        );

        assertEquals(2, result.attempts());
        assertEquals(2, browsers.size());
        assertTrue(browsers.get(0).closed);
        assertTrue(browsers.get(1).closed);
        assertTrue(retryPrompt.get().contains("[Harness Verification Feedback from Attempt 1]"));
        assertTrue(result.verification().passed());
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
    }

    @Test
    @DisplayName("10.2 耗尽重试次数仍未通过校验时：如实返回 FAIL 结果")
    void exhaustedRetriesReturnsFailedVerification() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("第 1 次胡说")
                .enqueueText("第 2 次继续胡说");

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞文章",
                "faux/stubborn",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(2)
                        .browserFactory(MockBrowserSession::new)
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .disableAutoLogin()
                        .build()
        );

        assertEquals(2, result.attempts());
        assertFalse(result.verification().passed());
    }

    @Test
    @DisplayName("10.3 回归测试（AUD-001）：点击原本已投票的陷阱文章 up_41 必须判 FAIL 且不误触发 SUCCESS")
    void verifierRejectsAlreadyVotedTrapStory() {
        MockBrowserSession mockBrowser = new MockBrowserSession();
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id='up_41']\"}"))
                .enqueueText("我已经点赞 41 了。");

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞未投文章",
                "faux/trap",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(1)
                        .browserFactory(() -> mockBrowser)
                        .disableAutoLogin()
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .build()
        );

        assertNotEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
        assertFalse(result.verification().passed());
        assertTrue(result.verification().reason().contains("already voted"));
    }

    @Test
    @DisplayName("10.4 回归测试（AUD-015 & AUD-017）：首页带 query 参数合法通过，且重试反馈注入上次轨迹摘要")
    void frontpageQueryUrlPassesAndRetryIncludesTraceSummary() {
        var trace = List.of(new AgentLoop.LoopIteration(
                1, "tool_calls",
                List.of(new AgentLoop.ToolEvent(
                        "browser_click",
                        "{\"selector\":\"a[id='up_102']\"}",
                        "Clicked element id=\"up_102\" — now at http://127.0.0.1:5555/news?p=1",
                        false
                )),
                3, false
        ));
        var exec = new AgentHarness.HarnessExecutionResult("t", "m", "a", 1, trace, AgentLoop.StoppedBy.SUCCESS);
        assertTrue(AgentHarness.verifySuccessfulUpvote(exec).passed());

        String retryPrompt = AgentHarness.buildAttemptTask("点赞", 2, "failed", "browser_get_stories -> browser_click");
        assertTrue(retryPrompt.contains("Previous attempt tool trace: browser_get_stories -> browser_click"));
    }
}
