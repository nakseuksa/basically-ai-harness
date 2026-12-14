package com.harness.eval;

import com.harness.agent.AgentHarness;
import com.harness.agent.AgentLoop;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * v12 Agent 轨迹回归评测引擎（Eval-Driven Harness Iteration）：
 * 把第 01 课的 Eval Harness 思想与第 05-11 课的 Agent Harness 彻底合拢，
 * 批量评估 Agent 在一组任务上的语义通过率、步数预算遵守率、工具错误率与护栏熔断情况。
 */
public final class AgentEvalRunner {

    public record AgentEvalCase(
            String id,
            String description,
            Supplier<AgentLoop.LoopResult> runner,
            Function<AgentLoop.LoopResult, AgentHarness.VerifyResult> verifier,
            int maxAllowedIterations
    ) {}

    public record CaseOutcome(
            String id,
            boolean verified,
            boolean withinBudget,
            boolean passed,
            int iterations,
            int toolErrors,
            AgentLoop.StoppedBy stoppedBy,
            String reason
    ) {}

    public record EvalReport(
            List<CaseOutcome> outcomes,
            int passedCount,
            int total,
            double passRate,
            double avgIterations,
            int totalToolErrors,
            long guardrailTrips
    ) {
        public String formatSummaryTable() {
            StringBuilder sb = new StringBuilder();
            sb.append(String.format("%-26s %-6s %-6s %-6s %-10s %s%n",
                    "caseId", "pass", "iters", "errs", "stoppedBy", "reason"));
            sb.append("-".repeat(86)).append('\n');
            for (CaseOutcome o : outcomes) {
                sb.append(String.format("%-26s %-6s %-6d %-6d %-10s %s%n",
                        o.id(),
                        o.passed() ? "PASS" : "FAIL",
                        o.iterations(),
                        o.toolErrors(),
                        o.stoppedBy(),
                        o.reason()));
            }
            sb.append(String.format("%nSummary: %d/%d passed (%.0f%%) | avgIters=%.2f | toolErrors=%d | guardrailTrips=%d%n",
                    passedCount, total, passRate * 100.0, avgIterations, totalToolErrors, guardrailTrips));
            return sb.toString();
        }
    }

    private AgentEvalRunner() {}

    public static EvalReport evaluate(List<AgentEvalCase> cases) {
        List<CaseOutcome> outcomes = new ArrayList<>(cases.size());

        for (AgentEvalCase evalCase : cases) {
            try {
                AgentLoop.LoopResult loopResult = evalCase.runner().get();
                AgentHarness.VerifyResult verify = evalCase.verifier().apply(loopResult);

                int toolErrors = (int) loopResult.trace().stream()
                        .flatMap(iter -> iter.toolEvents().stream())
                        .filter(AgentLoop.ToolEvent::isError)
                        .count();

                boolean withinBudget = loopResult.iterations() <= evalCase.maxAllowedIterations();
                boolean passed = verify.passed() && withinBudget;
                String reason = !verify.passed()
                        ? verify.reason()
                        : (!withinBudget
                        ? "Exceeded iteration budget (" + loopResult.iterations() + " > " + evalCase.maxAllowedIterations() + ")"
                        : verify.reason());

                outcomes.add(new CaseOutcome(
                        evalCase.id(),
                        verify.passed(),
                        withinBudget,
                        passed,
                        loopResult.iterations(),
                        toolErrors,
                        loopResult.stoppedBy(),
                        reason
                ));
            } catch (Exception err) {
                String msg = err.getMessage() != null ? err.getMessage() : err.toString();
                outcomes.add(new CaseOutcome(
                        evalCase.id(),
                        false,
                        false,
                        false,
                        0,
                        1,
                        AgentLoop.StoppedBy.GUARDRAIL,
                        "Case threw exception: " + msg
                ));
            }
        }

        int total = outcomes.size();
        int passedCount = (int) outcomes.stream().filter(CaseOutcome::passed).count();
        double passRate = total == 0 ? 0.0 : (double) passedCount / total;
        double avgIters = total == 0 ? 0.0
                : outcomes.stream().mapToInt(CaseOutcome::iterations).average().orElse(0.0);
        int totalErrors = outcomes.stream().mapToInt(CaseOutcome::toolErrors).sum();
        long guardrailTrips = outcomes.stream()
                .filter(o -> o.stoppedBy() == AgentLoop.StoppedBy.GUARDRAIL)
                .count();

        return new EvalReport(
                List.copyOf(outcomes),
                passedCount,
                total,
                passRate,
                avgIters,
                totalErrors,
                guardrailTrips
        );
    }
}
