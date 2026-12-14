package com.harness.agent;

import com.harness.web.LocalHnServer;
import org.springframework.ai.chat.model.ChatModel;

/**
 * v09 Spring AI 2.0 浏览器 Agent Harness 入口（默认启动内置本地靶场 LocalHnServer）。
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
                    new AgentHarness.LoginCredentials(LocalHnServer.DEMO_USER, LocalHnServer.DEMO_PASS)
            );
        }
    }

    private static void runAgainstUrl(
            String url,
            String modelId,
            ChatModel model,
            AgentHarness.LoginCredentials defaultCreds
    ) {
        String task = """
                Upvote the highest-ranked unvoted story at %s.
                1. Navigate to %s.
                2. Call browser_get_stories to inspect ranked stories.
                3. Find the highest-ranked story where alreadyVoted is false.
                4. Click its upvote arrow using selector a[id="up_STORYID"].
                """.formatted(url, url).strip();

        AgentHarness.HarnessOptions.Builder opts = AgentHarness.HarnessOptions.builder();
        if (defaultCreds != null) {
            opts.autoLogin(defaultCreds);
        }
        AgentHarness.HarnessResult result = AgentHarness.runHarness(task, modelId, model, opts.build());
        AgentHarness.printHarnessResult(result);
    }
}
