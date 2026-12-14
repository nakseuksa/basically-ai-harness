package com.harness.agent;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import org.springframework.ai.chat.model.ChatModel;

import java.net.URI;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * v10 完整 AgentHarness（加入独立语义校验 Verify 与诊断反馈自愈重试 Feedback-Driven Retry）：
 *  - 护栏抓结构性失控（步数/消息/连错），Verify 抓语义性撒谎与陷阱误点（AUD-001）
 *  - 自动登录处理器严格执行域名与精确路径白名单（AUD-011）
 *  - 第 N 次尝试未通过 Verify 时，把失败原因与上次工具轨迹摘要注入第 N+1 次尝试的任务提示词中（AUD-015）
 */
public final class AgentHarness {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Pattern UPVOTE_ID_PATTERN = Pattern.compile("up_(\\d+)");

    public record VerifyResult(boolean passed, String reason) {}

    public record LoginCredentials(String username, String password) {}

    public record HarnessExecutionResult(
            String task,
            String model,
            String answer,
            int iterations,
            List<AgentLoop.LoopIteration> trace,
            AgentLoop.StoppedBy stoppedBy
    ) {}

    public record HarnessResult(
            String task,
            String model,
            String answer,
            int iterations,
            List<AgentLoop.LoopIteration> trace,
            AgentLoop.StoppedBy stoppedBy,
            int attempts,
            VerifyResult verification
    ) {}

    public record HarnessOptions(
            Function<HarnessExecutionResult, VerifyResult> verify,
            int maxAttempts,
            Guardrail guardrails,
            LoginCredentials autoLogin,
            boolean autoLoginDisabled,
            Supplier<BrowserEnvironment> browserFactory
    ) {
        public static Builder builder() {
            return new Builder();
        }

        public static HarnessOptions defaults() {
            return builder().build();
        }

        public static final class Builder {
            private Function<HarnessExecutionResult, VerifyResult> verify;
            private int maxAttempts = 1;
            private Guardrail guardrails = Guardrail.defaultGuardrails();
            private LoginCredentials autoLogin;
            private boolean autoLoginDisabled = false;
            private Supplier<BrowserEnvironment> browserFactory = BrowserSession::new;

            public Builder verify(Function<HarnessExecutionResult, VerifyResult> verify) {
                this.verify = verify;
                return this;
            }

            public Builder maxAttempts(int maxAttempts) {
                this.maxAttempts = maxAttempts;
                return this;
            }

            public Builder guardrails(Guardrail guardrails) {
                this.guardrails = guardrails;
                return this;
            }

            public Builder autoLogin(LoginCredentials credentials) {
                this.autoLogin = credentials;
                this.autoLoginDisabled = false;
                return this;
            }

            public Builder disableAutoLogin() {
                this.autoLogin = null;
                this.autoLoginDisabled = true;
                return this;
            }

            public Builder browserFactory(Supplier<BrowserEnvironment> browserFactory) {
                this.browserFactory = browserFactory;
                return this;
            }

            public HarnessOptions build() {
                return new HarnessOptions(
                        verify,
                        maxAttempts,
                        guardrails,
                        autoLogin,
                        autoLoginDisabled,
                        browserFactory
                );
            }
        }
    }

    private AgentHarness() {}

    public static HarnessResult runHarness(
            String task,
            String modelName,
            ChatModel model,
            HarnessOptions options
    ) {
        int maxAttempts = Math.max(1, options.maxAttempts());
        String lastFailureReason = null;
        String lastTraceSummary = null;

        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            String effectiveTask = buildAttemptTask(task, attempt, lastFailureReason, lastTraceSummary);
            HarnessExecutionResult exec = runHarnessAttempt(effectiveTask, modelName, model, options);
            VerifyResult verification = options.verify() != null ? options.verify().apply(exec) : null;

            HarnessResult latest = new HarnessResult(
                    task,
                    exec.model(),
                    exec.answer(),
                    exec.iterations(),
                    exec.trace(),
                    exec.stoppedBy(),
                    attempt,
                    verification
            );

            if (verification == null || verification.passed() || attempt == maxAttempts) {
                return latest;
            }

            lastFailureReason = verification.reason();
            lastTraceSummary = summarizeTrace(exec.trace());
            System.out.printf("%nAttempt %d failed verification (%s) — retrying (%d/%d)...%n%n",
                    attempt, lastFailureReason, attempt + 1, maxAttempts);
        }

        throw new IllegalStateException("Harness finished without producing a result");
    }

    public static String buildAttemptTask(String originalTask, int attempt, String lastFailureReason) {
        return buildAttemptTask(originalTask, attempt, lastFailureReason, null);
    }

    public static String buildAttemptTask(
            String originalTask,
            int attempt,
            String lastFailureReason,
            String lastTraceSummary
    ) {
        if (attempt <= 1 || lastFailureReason == null || lastFailureReason.isBlank()) {
            return originalTask;
        }
        String traceLine = (lastTraceSummary != null && !lastTraceSummary.isBlank())
                ? "Previous attempt tool trace: " + lastTraceSummary + "\n"
                : "";
        return originalTask
                + "\n\n[Harness Verification Feedback from Attempt " + (attempt - 1) + "]\n"
                + "Your previous attempt failed verification: " + lastFailureReason + "\n"
                + traceLine
                + "You MUST address this failure explicitly using the available tools instead of guessing.";
    }

    public static String summarizeTrace(List<AgentLoop.LoopIteration> trace) {
        if (trace == null || trace.isEmpty()) {
            return "(no iterations)";
        }
        String steps = trace.stream()
                .flatMap(iter -> iter.toolEvents().stream())
                .map(e -> e.tool() + (e.isError() ? "[ERR]" : ""))
                .collect(Collectors.joining(" -> "));
        return steps.isEmpty() ? "(no tools called)" : steps;
    }

    /**
     * 轨迹级点赞校验（生产环境优先配合环境状态校验，例如 LocalHnServer.isVoted(id)）：
     *  - 解析 browser_get_stories 结果，严格拒绝点击原本已投过票（alreadyVoted=true）的陷阱文章（AUD-001）
     *  - 校验落点 URL 匹配首页正则（兼容 query/hash，AUD-017），并忽略出错调用
     */
    public static VerifyResult verifySuccessfulUpvote(HarnessExecutionResult result) {
        Set<String> alreadyVotedIds = extractAlreadyVotedStoryIds(result.trace());
        String trapClickedId = null;

        List<AgentLoop.ToolEvent> events = result.trace().stream()
                .flatMap(iter -> iter.toolEvents().stream())
                .toList();

        for (AgentLoop.ToolEvent e : events) {
            if (!"browser_click".equals(e.tool()) || e.isError() || e.arguments() == null || e.result() == null) {
                continue;
            }
            Matcher idMatcher = UPVOTE_ID_PATTERN.matcher(e.arguments());
            if (!idMatcher.find()) {
                continue;
            }
            String storyId = idMatcher.group(1);

            String landedUrl = extractLandingUrl(e.result());
            if (landedUrl == null || !BrowserTools.FRONTPAGE_PATTERN.matcher(landedUrl).find()) {
                continue;
            }

            if (alreadyVotedIds.contains(storyId)) {
                trapClickedId = storyId;
                continue;
            }

            return new VerifyResult(true, "Upvote click confirmed for unvoted story " + storyId + " — landed on " + landedUrl);
        }

        if (trapClickedId != null) {
            return new VerifyResult(
                    false,
                    "Clicked story " + trapClickedId + " was already voted (trap story) — must upvote an unvoted story"
            );
        }

        return new VerifyResult(
                false,
                "No successful upvote click found in trace (model may have skipped tools or login failed)"
        );
    }

    private static Set<String> extractAlreadyVotedStoryIds(List<AgentLoop.LoopIteration> trace) {
        Set<String> ids = new HashSet<>();
        if (trace == null) return ids;
        for (AgentLoop.LoopIteration iter : trace) {
            for (AgentLoop.ToolEvent ev : iter.toolEvents()) {
                if ("browser_get_stories".equals(ev.tool()) && ev.result() != null) {
                    try {
                        List<BrowserTools.StorySummary> stories = JSON.readValue(ev.result(), new TypeReference<>() {});
                        for (BrowserTools.StorySummary s : stories) {
                            if (s.alreadyVoted() && s.id() != null) {
                                ids.add(s.id());
                            }
                        }
                    } catch (Exception ignored) {
                        // Ignore non-JSON mock outputs
                    }
                }
            }
        }
        return ids;
    }

    private static String extractLandingUrl(String resultText) {
        // 优先取自动登录回放后的最终落点，否则取 browser_click 自身的 "now at <url>"
        int afterLoginIdx = resultText.indexOf("Current page is now ");
        if (afterLoginIdx >= 0 && !resultText.contains("Auto-login failed")) {
            String after = resultText.substring(afterLoginIdx + "Current page is now ".length()).trim();
            int end = findUrlEnd(after);
            return after.substring(0, end).trim();
        }
        int nowAtIdx = resultText.indexOf("now at ");
        if (nowAtIdx >= 0) {
            String after = resultText.substring(nowAtIdx + "now at ".length()).trim();
            int newline = after.indexOf('\n');
            if (newline >= 0) after = after.substring(0, newline).trim();
            return after;
        }
        return null;
    }

    private static int findUrlEnd(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isWhitespace(c) || (c == '.' && (i + 1 == s.length() || Character.isWhitespace(s.charAt(i + 1))))) {
                return i;
            }
        }
        return s.length();
    }

    /**
     * 凭据安全白名单（AUD-011）：仅允许在可信域名（HN 官方或本地靶场）的精确 `/login` / `/vote` 路径自动填表。
     */
    public static boolean isAllowedLoginUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return false;
        }
        try {
            URI uri = URI.create(rawUrl);
            String host = uri.getHost();
            String path = uri.getPath();
            if (host == null || path == null) {
                return false;
            }
            boolean trustedHost = "news.ycombinator.com".equalsIgnoreCase(host)
                    || "127.0.0.1".equals(host)
                    || "localhost".equalsIgnoreCase(host);
            boolean loginPath = "/login".equals(path) || "/vote".equals(path);
            return trustedHost && loginPath;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void printHarnessResult(HarnessResult result) {
        System.out.println("\n─── Agent trace ───────────────────────────\n");
        for (AgentLoop.LoopIteration iteration : result.trace()) {
            String trimNote = iteration.contextTrimmed() ? " ✂ context trimmed" : "";
            String ctx = "[ctx: " + iteration.contextSize() + " msgs" + trimNote + "]";
            if ("tool_calls".equals(iteration.outcome())) {
                System.out.printf("[iter %d] %d tool call(s)  %s%n",
                        iteration.index(), iteration.toolEvents().size(), ctx);
                for (AgentLoop.ToolEvent event : iteration.toolEvents()) {
                    System.out.printf("           → %s(%s)%n", event.tool(), event.arguments());
                }
            } else {
                System.out.printf("[iter %d] answered  %s%n", iteration.index(), ctx);
            }
        }
        System.out.println("\n─── Result ────────────────────────────────\n");
        System.out.println(result.answer());
        System.out.printf("%nStopped by: %s after %d iteration(s)%n",
                result.stoppedBy(), result.iterations());
        System.out.printf("Attempts:   %d%n", result.attempts());
        if (result.verification() != null) {
            System.out.printf("Verify:     %s — %s%n",
                    result.verification().passed() ? "✓ PASS" : "✗ FAIL",
                    result.verification().reason());
        }
    }

    private static HarnessExecutionResult runHarnessAttempt(
            String task,
            String modelName,
            ChatModel model,
            HarnessOptions options
    ) {
        try (BrowserEnvironment browser = options.browserFactory().get()) {
            browser.open();

            AtomicReference<Guardrail.UpvotedStory> upvotedStory = new AtomicReference<>();
            AtomicReference<List<BrowserTools.StorySummary>> storiesData = new AtomicReference<>(List.of());

            List<org.springframework.ai.tool.ToolCallback> tools = BrowserTools.create(
                    browser,
                    new BrowserTools.ToolHooks(
                            storyId -> {
                                BrowserTools.StorySummary matched = storiesData.get().stream()
                                        .filter(s -> storyId.equals(s.id()))
                                        .findFirst()
                                        .orElse(null);
                                Guardrail.UpvotedStory info = matched != null
                                        ? new Guardrail.UpvotedStory(storyId, matched.title(), matched.rank())
                                        : new Guardrail.UpvotedStory(storyId, null, null);
                                upvotedStory.set(info);
                            },
                            storiesData::set
                    )
            );

            LoginCredentials creds = resolveLoginCredentials(options);
            Function<String, AgentLoop.ToolEvent> loginHandler = creds == null ? null : toolName -> {
                if (!"browser_click".equals(toolName) && !"browser_navigate".equals(toolName)) {
                    return null;
                }
                String currentUrl = browser.getUrl();
                if (!isAllowedLoginUrl(currentUrl)) {
                    return null;
                }
                try {
                    browser.fill("input[name='acct']", creds.username());
                    browser.fill("input[name='pw']", creds.password());
                    browser.click("input[type='submit']");
                    return new AgentLoop.ToolEvent(
                            "harness_auto_login",
                            "{}",
                            "Harness automatically handled login at " + currentUrl
                                    + ". Current page is now " + browser.getUrl()
                                    + ". Verify whether your target action took effect before finishing."
                    );
                } catch (Exception err) {
                    return new AgentLoop.ToolEvent(
                            "harness_auto_login",
                            "{}",
                            "Auto-login failed at " + currentUrl + ": " + err.getMessage(),
                            true
                    );
                }
            };

            Guardrail combined = Guardrail.combine(
                    Guardrail.stopAfterUpvote(upvotedStory::get),
                    options.guardrails() != null ? options.guardrails() : Guardrail.defaultGuardrails()
            );

            AgentLoop.LoopResult loopResult = AgentLoop.run(
                    model,
                    task,
                    tools,
                    AgentLoop.LoopOptions.builder()
                            .guardrails(combined)
                            .afterToolExecution(loginHandler)
                            .build()
            );

            return new HarnessExecutionResult(
                    task,
                    modelName,
                    loopResult.answer(),
                    loopResult.iterations(),
                    loopResult.trace(),
                    loopResult.stoppedBy()
            );
        }
    }

    private static LoginCredentials resolveLoginCredentials(HarnessOptions options) {
        if (options.autoLoginDisabled()) {
            return null;
        }
        if (options.autoLogin() != null) {
            return options.autoLogin();
        }
        String user = EnvConfig.get("HN_USERNAME");
        String pass = EnvConfig.get("HN_PASSWORD");
        return (user != null && pass != null) ? new LoginCredentials(user, pass) : null;
    }
}
