package com.harness.agent;

import org.springframework.ai.chat.model.ChatModel;

/**
 * PART 7: Agent harness entrypoint (`./gradlew runAgent`).
 */
public final class AgentMain {
    private static final String TASK = """
            Upvote a story on Hacker News.

            Go to https://news.ycombinator.com.
            Call browser_get_stories to see ranked stories with their IDs and voted status.
            Find the highest-ranked story where alreadyVoted is false.
            Click its upvote arrow using the exact selector: a[id="up_STORYID"] (replace STORYID with the actual id).
            """.strip();

    public static void main(String[] args) {
        String modelId = EnvConfig.getOrDefault("MODEL", "openai/gpt-3.5-turbo-0613");
        System.out.println("Model: " + modelId);
        System.out.println("Task:  upvote on Hacker News\n");

        ChatModel model = ModelFactory.openRouter(modelId);
        AgentHarness.HarnessResult result = AgentHarness.runHarness(
                TASK,
                modelId,
                model,
                AgentHarness.HarnessOptions.builder()
                        .verify(AgentHarness::verifySuccessfulUpvote)
                        .build()
        );

        AgentHarness.printHarnessResult(result);
    }
}
