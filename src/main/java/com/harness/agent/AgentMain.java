package com.harness.agent;

import com.harness.web.LocalHnServer;
import org.springframework.ai.chat.model.ChatModel;

/**
 * v09 浏览器 Agent Harness 命令行入口（`./gradlew runAgent`）。
 * 默认自动启动零依赖本地靶场 `LocalHnServer`（免外网、免注册 HN 账号），
 * 如需体验真实线上 Hacker News，可在 `.env` 中设置 `TARGET_URL=https://news.ycombinator.com`。
 */
public final class AgentMain {

    public static void main(String[] args) throws Exception {
        String modelId = EnvConfig.getOrDefault("MODEL", "openai/gpt-4o-mini");
        String customTarget = EnvConfig.get("TARGET_URL");
        ChatModel model = ModelFactory.createDefault(modelId);

        if (customTarget != null) {
            runAgainstUrl(customTarget, modelId, model, null);
            return;
        }

        try (LocalHnServer localServer = new LocalHnServer()) {
            System.out.println("Local HN Sandbox started at: " + localServer.baseUrl());
            runAgainstUrl(
                    localServer.baseUrl(),
                    modelId,
                    model,
                    new AgentHarness.LoginCredentials(LocalHnServer.DEMO_USER, LocalHnServer.DEMO_PASS),
                    exec -> localServer.isVoted("102")
                            ? new AgentHarness.VerifyResult(true, "Environment state confirmed: story 102 is voted on LocalHnServer")
                            : new AgentHarness.VerifyResult(false, "Environment state check failed: story 102 is still unvoted on LocalHnServer")
            );
        }
    }

    private static void runAgainstUrl(
            String url,
            String modelId,
            ChatModel model,
            AgentHarness.LoginCredentials defaultCreds
    ) {
        runAgainstUrl(url, modelId, model, defaultCreds, AgentHarness::verifySuccessfulUpvote);
    }

    private static void runAgainstUrl(
            String url,
            String modelId,
            ChatModel model,
            AgentHarness.LoginCredentials defaultCreds,
            java.util.function.Function<AgentHarness.HarnessExecutionResult, AgentHarness.VerifyResult> verifier
    ) {
        String task = """
                Upvote the highest-ranked unvoted story at %s.

                1. Navigate to %s.
                2. Call browser_get_stories to see ranked stories with their IDs and voted status.
                3. Find the highest-ranked story where alreadyVoted is false.
                4. Click its upvote arrow using the exact selector: a[id="up_STORYID"].
                """.formatted(url, url).strip();

        AgentHarness.HarnessOptions.Builder opts = AgentHarness.HarnessOptions.builder()
                .verify(verifier)
                .maxAttempts(2);
        if (defaultCreds != null) {
            opts.autoLogin(defaultCreds);
        }

        AgentHarness.HarnessResult result = AgentHarness.runHarness(task, modelId, model, opts.build());
        AgentHarness.printHarnessResult(result);
    }
}
