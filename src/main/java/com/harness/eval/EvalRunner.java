package com.harness.eval;

import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * PART 4: The runner.
 * Loops over every test case, calls the ChatModel, scores the result,
 * and tracks whether the model fell for the trap hallucination.
 */
public final class EvalRunner {
    public record RunResult(
            String id,
            String expected,
            String actual,
            String trap,
            boolean fellForTrap,
            double score,
            boolean passed,
            long latencyMs
    ) {}

    public record EvalRun(
            String model,
            List<RunResult> results,
            int passed,
            int total,
            double avgScore,
            double avgLatencyMs
    ) {
        public long trapCount() {
            return results.stream().filter(RunResult::fellForTrap).count();
        }
    }

    private EvalRunner() {}

    public static EvalRun runEval(
            List<TestCase> cases,
            String modelName,
            ChatModel model,
            Scorers.Scorer scorer
    ) {
        List<RunResult> results = new ArrayList<>(cases.size());

        for (TestCase testCase : cases) {
            long start = System.currentTimeMillis();
            String actual = EvalModel.callModel(model, testCase.input());
            long latencyMs = System.currentTimeMillis() - start;
            double score = scorer.score(actual, testCase.expected());

            boolean fellForTrap = testCase.trap() != null
                    && actual.toLowerCase(Locale.ROOT)
                    .contains(testCase.trap().toLowerCase(Locale.ROOT));

            results.add(new RunResult(
                    testCase.id(),
                    testCase.expected(),
                    actual,
                    testCase.trap(),
                    fellForTrap,
                    score,
                    score >= 1.0,
                    latencyMs
            ));
        }

        int passed = (int) results.stream().filter(RunResult::passed).count();
        int total = results.size();
        double avgScore = total == 0 ? 0.0
                : results.stream().mapToDouble(RunResult::score).average().orElse(0.0);
        double avgLatencyMs = total == 0 ? 0.0
                : results.stream().mapToLong(RunResult::latencyMs).average().orElse(0.0);

        return new EvalRun(modelName, List.copyOf(results), passed, total, avgScore, avgLatencyMs);
    }
}
