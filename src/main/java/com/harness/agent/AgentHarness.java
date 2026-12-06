package com.harness.agent;

import dev.langchain4j.model.chat.ChatModel;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;

/**
 * PART 6: The Agent Harness.
 * Owns the full environment lifecycle (`try (var browser = ...)`), binds tools
 * and composable extensions/guardrails, runs the LangChain4j agent loop,
 * verifies semantic correctness, and retries on verification failure.
 */
public final class AgentHarness {
    private static final Pattern HN_FRONTPAGE_PATTERN =
            Pattern.compile("news\\.ycombinator\\.com/(news)?$");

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
        for (int attempt = 1; attempt <= maxAttempts; attempt++) {
            HarnessExecutionResult exec = runHarnessAttempt(task, modelName, model, options);
            VerifyResult verification = options.verify() != null ? options.verify().apply(exec) : null;

            HarnessResult latest = new HarnessResult(
                    exec.task(),
                    exec.model(),
                    exec.answer(),
                    exec.iterations(),
                    exec.trace(),
                    exec.stoppedBy(),
                    attempt,
                    verification
            );

            if ((verification != null && verification.passed()) || attempt == maxAttempts) {
                return latest;
            }

            System.out.printf("%nAttempt %d failed — retrying (%d/%d)...%n%n",
                    attempt, attempt + 1, maxAttempts);
        }

        throw new IllegalStateException("Harness finished without producing a result");
    }

    public static VerifyResult verifySuccessfulUpvote(HarnessExecutionResult result) {
        return result.trace().stream()
                .flatMap(iter -> iter.toolEvents().stream())
                .filter(e -> "browser_click".equals(e.tool())
                        && e.arguments() != null && e.arguments().contains("up_")
                        && e.result() != null && e.result().contains("now at "))
                .filter(e -> {
                    String after = e.result().substring(e.result().indexOf("now at ") + 7).trim();
                    int newline = after.indexOf('\n');
                    if (newline >= 0) after = after.substring(0, newline).trim();
                    return HN_FRONTPAGE_PATTERN.matcher(after).find();
                })
                .findFirst()
                .map(e -> {
                    String url = e.result().substring(e.result().indexOf("now at ") + 7).trim();
                    return new VerifyResult(true, "Upvote click confirmed — landed on " + url);
                })
                .orElseGet(() -> new VerifyResult(
                        false,
                        "No successful upvote click found in trace (all arrows may be hidden, or login failed)"
                ));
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
                    String preview = event.result().length() > 120
                            ? event.result().substring(0, 120) + "…"
                            : event.result();
                    System.out.printf("             %s%n", preview);
                }
            } else {
                System.out.printf("[iter %d] answered  %s%n", iteration.index(), ctx);
            }
            System.out.println();
        }

        System.out.println("─── Result ────────────────────────────────\n");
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
        // Java try-with-resources guarantees the browser is ALWAYS closed — even on error
        try (BrowserEnvironment browser = options.browserFactory().get()) {
            browser.open();

            AtomicReference<Guardrail.UpvotedStory> upvotedStory = new AtomicReference<>();
            AtomicReference<List<BrowserTools.StorySummary>> storiesData = new AtomicReference<>(List.of());

            List<ToolDefinition> tools = BrowserTools.create(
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
                                System.out.printf("%n[harness] Upvote successful for story ID %s — stopping early%n%n",
                                        storyId);
                            },
                            storiesData::set
                    )
            );

            LoginCredentials creds = resolveLoginCredentials(options);
            Supplier<AgentLoop.ToolEvent> loginHandler = creds == null ? null : () -> {
                String currentUrl = browser.getUrl();
                boolean isLoginPage = currentUrl != null
                        && (currentUrl.contains("login") || currentUrl.contains("vote"));
                if (!isLoginPage) {
                    return null;
                }

                System.out.println("\n[harness] Login redirect detected — handling automatically...");
                try {
                    browser.fill("input[name='acct']", creds.username());
                    browser.fill("input[name='pw']", creds.password());
                    browser.click("input[type='submit']");
                    System.out.println("[harness] Login completed — agent can continue\n");
                    return new AgentLoop.ToolEvent(
                            "harness_auto_login",
                            "{}",
                            "Harness automatically handled login at " + currentUrl
                                    + ". You are now authenticated and back at " + browser.getUrl() + "."
                    );
                } catch (Exception err) {
                    System.out.printf("[harness] Login failed: %s%n%n", err.getMessage());
                    return null;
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
