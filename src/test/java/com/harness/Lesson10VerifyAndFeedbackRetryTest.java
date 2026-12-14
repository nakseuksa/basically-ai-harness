package com.harness;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.support.FauxChatModel;
import com.harness.support.MockBrowserSession;
import dev.langchain4j.data.message.UserMessage;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import static com.harness.support.FauxChatModel.toolCall;
import static org.junit.jupiter.api.Assertions.*;

/**
 * 第 10 课：语义校验（Verify）与带诊断反馈的自愈重试（Feedback-Driven Retry）
 */
@DisplayName("Lesson 10: 语义校验与诊断反馈自愈重试")
class Lesson10VerifyAndFeedbackRetryTest {

    @Test
    @DisplayName("10.1 核心洞见：模型跳过工具瞎编成功 -> 护栏未触发但 Verify 精准抓捕 -> 将诊断反馈注入第 2 次重试后成功")
    void verifyCatchesHallucinationAndInjectsFeedbackIntoRetry() {
        List<MockBrowserSession> createdBrowsers = new ArrayList<>();
        AtomicReference<String> secondAttemptPrompt = new AtomicReference<>("");

        FauxChatModel model = new FauxChatModel()
                // 第 1 次尝试：模型偷懒直接瞎编“我已经点赞成功了！”（护栏没被触发，只有 Verify 能识破！）
                .enqueueText("我已经帮你在 Hacker News 上点赞了排名第一的文章！")
                // 第 2 次尝试：模型收到了 Harness 注入的上次校验失败诊断原因，老老实实调用工具
                .enqueue(req -> {
                    String userPrompt = req.messages().stream()
                            .filter(UserMessage.class::isInstance)
                            .map(m -> ((UserMessage) m).singleText())
                            .findFirst()
                            .orElse("");
                    secondAttemptPrompt.set(userPrompt);
                    return FauxChatModel.toolCallResponse(
                            toolCall("browser_navigate", "{\"url\":\"https://news.ycombinator.com\"}")
                    );
                })
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "给 HN 排名最高且未点赞的文章点赞",
                "faux/feedback-retry-model",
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

        // 关键断言：第 2 次重试不是盲目重跑，而是精确带上了第 1 次失败的诊断原因！
        assertTrue(secondAttemptPrompt.get().contains("[Harness Verification Feedback from Attempt 1]"));
        assertTrue(secondAttemptPrompt.get().contains("No successful upvote click found in trace"));

        assertNotNull(result.verification());
        assertTrue(result.verification().passed());
        assertEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy());
    }

    @Test
    @DisplayName("10.2 达到 maxAttempts 仍未通过校验时：如实返回 FAIL 校验结果而非静默伪装成功")
    void exhaustedRetriesReturnsFailedVerification() {
        FauxChatModel model = new FauxChatModel()
                .enqueueText("第 1 次瞎编成功")
                .enqueueText("第 2 次依然瞎编成功");

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞文章",
                "faux/stubborn-model",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(2)
                        .browserFactory(MockBrowserSession::new)
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .disableAutoLogin()
                        .build()
        );

        assertEquals(2, result.attempts());
        assertNotNull(result.verification());
        assertFalse(result.verification().passed());
        assertEquals(AgentLoop.StoppedBy.MODEL, result.stoppedBy());
    }

    @Test
    @DisplayName("10.3 自定义业务轨迹校验：要求必须先调用 browser_get_stories 查列表才允许通过")
    void customTraceVerificationPolicy() {
        FauxChatModel model = new FauxChatModel()
                // 盲点 up_42 而未先调用 browser_get_stories
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id=\\\"up_42\\\"]\"}"));

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "先查看列表再点赞",
                "faux/blind-clicker",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(1)
                        .browserFactory(MockBrowserSession::new)
                        .disableAutoLogin()
                        .verify(exec -> {
                            boolean listed = exec.trace().stream()
                                    .flatMap(i -> i.toolEvents().stream())
                                    .anyMatch(e -> "browser_get_stories".equals(e.tool()));
                            return listed
                                    ? AgentHarness.verifySuccessfulUpvote(exec)
                                    : new AgentHarness.VerifyResult(false, "Must inspect stories via browser_get_stories before clicking");
                        })
                        .build()
        );

        assertFalse(result.verification().passed());
        assertTrue(result.verification().reason().contains("browser_get_stories"));
    }

    @Test
    @DisplayName("10.4 回归测试（AUD-001）：点击原本已投票的陷阱文章（alreadyVoted=true）必须被 Verify 拒判，且不误触发 SUCCESS")
    void verifierRejectsClickingAlreadyVotedTrapStory() {
        MockBrowserSession mockBrowser = new MockBrowserSession();
        // 模拟模型误点了第 1 篇已投票陷阱文章 up_41（MockBrowserSession 中 id=41 为 alreadyVoted=true）
        FauxChatModel model = new FauxChatModel()
                .enqueueToolCalls(toolCall("browser_get_stories", "{}"))
                .enqueueToolCalls(toolCall("browser_click", "{\"selector\":\"a[id='up_41']\"}"))
                .enqueueText("我已经点赞 41 了。");

        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                "点赞未投文章",
                "faux/trap-clicker",
                model,
                AgentHarness.HarnessOptions.builder()
                        .maxAttempts(1)
                        .browserFactory(() -> mockBrowser)
                        .disableAutoLogin()
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .build()
        );

        assertNotEquals(AgentLoop.StoppedBy.SUCCESS, result.stoppedBy(), "点中已投陷阱绝不能触发 SUCCESS 提前终止");
        assertNotNull(result.verification());
        assertFalse(result.verification().passed(), "点击 alreadyVoted=true 的陷阱文章必须判 FAIL");
        assertTrue(result.verification().reason().contains("already voted"));
    }

    @Test
    @DisplayName("10.5 回归测试（AUD-015 & AUD-017）：首页带 query 参数 /news?p=1 合法通过，且重试反馈携带上次轨迹摘要")
    void frontpageQueryUrlPassesAndRetryInjectsTraceSummary() {
        var traceWithQuery = List.of(new AgentLoop.LoopIteration(
                1,
                "tool_calls",
                List.of(new AgentLoop.ToolEvent(
                        "browser_click",
                        "{\"selector\":\"a[id='up_102']\"}",
                        "Clicked element id=\"up_102\" — now at http://127.0.0.1:5555/news?p=1",
                        false
                )),
                3,
                false
        ));
        var exec = new AgentHarness.HarnessExecutionResult("t", "m", "a", 1, traceWithQuery, AgentLoop.StoppedBy.SUCCESS);
        AgentHarness.VerifyResult verify = AgentHarness.verifySuccessfulUpvote(exec);
        assertTrue(verify.passed());

        String retryPrompt = AgentHarness.buildAttemptTask("点赞未投文章", 2, "Clicked trap story 101", "browser_get_stories -> browser_click");
        assertTrue(retryPrompt.contains("Previous attempt tool trace: browser_get_stories -> browser_click"));
    }
}
