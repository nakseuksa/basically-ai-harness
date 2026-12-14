package com.harness.agent;

import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.tool.ToolCallback;

import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

/**
 * v09 Spring AI 2.0 AgentHarness（托管 BrowserEnvironment 生命周期与自动登录扩展）。
 */
public final class AgentHarness {

    public record LoginCredentials(String username, String password) {}

    public record HarnessResult(
            String task,
            String model,
            String answer,
            int iterations,
            List<AgentLoop.LoopIteration> trace,
            AgentLoop.StoppedBy stoppedBy
    ) {}

    public record HarnessOptions(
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
            private Guardrail guardrails = Guardrail.defaultGuardrails();
            private LoginCredentials autoLogin;
            private boolean autoLoginDisabled = false;
            private Supplier<BrowserEnvironment> browserFactory = BrowserSession::new;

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
                return new HarnessOptions(guardrails, autoLogin, autoLoginDisabled, browserFactory);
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
        try (BrowserEnvironment browser = options.browserFactory().get()) {
            browser.open();

            AtomicReference<Guardrail.UpvotedStory> upvotedStory = new AtomicReference<>();
            AtomicReference<List<BrowserTools.StorySummary>> storiesData = new AtomicReference<>(List.of());

            List<ToolCallback> tools = BrowserTools.create(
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
            java.util.function.Function<String, AgentLoop.ToolEvent> loginHandler = creds == null ? null : toolName -> {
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

            return new HarnessResult(
                    task,
                    modelName,
                    loopResult.answer(),
                    loopResult.iterations(),
                    loopResult.trace(),
                    loopResult.stoppedBy()
            );
        }
    }

    public static boolean isAllowedLoginUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return false;
        }
        try {
            java.net.URI uri = java.net.URI.create(rawUrl);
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
            System.out.printf("[iter %d] %s [ctx: %d msgs]%n",
                    iteration.index(), iteration.outcome(), iteration.contextSize());
        }
        System.out.println("\n─── Result ────────────────────────────────\n");
        System.out.println(result.answer());
    }

    private static LoginCredentials resolveLoginCredentials(HarnessOptions options) {
        if (options.autoLoginDisabled()) return null;
        if (options.autoLogin() != null) return options.autoLogin();
        String user = EnvConfig.get("HN_USERNAME");
        String pass = EnvConfig.get("HN_PASSWORD");
        return (user != null && pass != null) ? new LoginCredentials(user, pass) : null;
    }
}
