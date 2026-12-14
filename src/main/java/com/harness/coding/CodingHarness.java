package com.harness.coding;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;
import com.harness.agent.Guardrail;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.tool.ToolCallback;

import java.nio.file.Path;
import java.util.List;
import java.util.function.Function;

/**
 * v11 Spring AI 2.0 本地代码修复 Harness（CodingHarness）。
 */
public final class CodingHarness {

    public record CodingResult(
            String answer,
            int iterations,
            int attempts,
            List<AgentLoop.LoopIteration> trace,
            AgentLoop.StoppedBy stoppedBy,
            AgentHarness.VerifyResult verification
    ) {}

    private CodingHarness() {}

    public static CodingResult run(
            Path workspaceRoot,
            String task,
            ChatModel model,
            Function<WorkspaceEnvironment, AgentHarness.VerifyResult> verifier,
            int maxAttempts,
            Guardrail guardrails
    ) {
        int attemptsLimit = Math.max(1, maxAttempts);
        String lastFailureReason = null;
        String lastTraceSummary = null;

        try (WorkspaceEnvironment env = new WorkspaceEnvironment(workspaceRoot)) {
            List<ToolCallback> tools = WorkspaceTools.create(env);

            for (int attempt = 1; attempt <= attemptsLimit; attempt++) {
                String effectiveTask = AgentHarness.buildAttemptTask(task, attempt, lastFailureReason, lastTraceSummary);
                AgentLoop.LoopResult loopResult = AgentLoop.run(
                        model,
                        effectiveTask,
                        tools,
                        AgentLoop.LoopOptions.builder()
                                .systemPrompt("""
                                        You are a disciplined software engineering agent operating inside a sandbox workspace.
                                        Always inspect files with list_files / grep_search / read_file before editing with replace_in_file.
                                        Make minimal, accurate fixes and explain what you changed.
                                        """.strip())
                                .guardrails(guardrails != null ? guardrails : Guardrail.defaultGuardrails())
                                .build()
                );

                AgentHarness.VerifyResult verification = verifier != null ? verifier.apply(env) : null;
                CodingResult current = new CodingResult(
                        loopResult.answer(),
                        loopResult.iterations(),
                        attempt,
                        loopResult.trace(),
                        loopResult.stoppedBy(),
                        verification
                );

                if (verification == null || verification.passed() || attempt == attemptsLimit) {
                    return current;
                }
                lastFailureReason = verification.reason();
                lastTraceSummary = AgentHarness.summarizeTrace(loopResult.trace());
            }
        }

        throw new IllegalStateException("CodingHarness finished without result");
    }
}
