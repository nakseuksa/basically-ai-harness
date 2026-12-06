package com.harness.eval;

import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * PART 5: The output entrypoint (`./gradlew runEval`).
 * Runs the same dataset across multiple OpenRouter models concurrently
 * using Java 21 virtual threads and prints a side-by-side comparison.
 */
public final class EvalMain {
    private static final List<String> MODELS = List.of(
            "ibm-granite/granite-4.0-h-micro",
            "anthropic/claude-haiku-4-5",
            "arcee-ai/trinity-large-preview:free"
    );

    public static void main(String[] args) throws Exception {
        List<EvalRunner.EvalRun> runs;
        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Callable<EvalRunner.EvalRun>> tasks = MODELS.stream()
                    .<Callable<EvalRunner.EvalRun>>map(modelId -> () -> EvalRunner.runEval(
                            Dataset.CASES,
                            modelId,
                            EvalModel.openRouter(modelId),
                            Scorers::contains
                    ))
                    .toList();

            List<Future<EvalRunner.EvalRun>> futures = executor.invokeAll(tasks);
            runs = futures.stream().map(f -> {
                try {
                    return f.get();
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            }).toList();
        }

        for (EvalRunner.EvalRun run : runs) {
            printRun(run);
        }
        printComparison(runs);
    }

    private static void printRun(EvalRunner.EvalRun run) {
        System.out.printf("%n=== %s ===%n%n", run.model());
        System.out.printf("%-24s %-6s %-6s %-12s %-28s %s%n",
                "id", "pass", "trap", "expected", "actual", "latencyMs");
        System.out.println("-".repeat(92));
        for (EvalRunner.RunResult r : run.results()) {
            System.out.printf("%-24s %-6s %-6s %-12s %-28s %dms%n",
                    r.id(),
                    r.passed() ? "✓" : "✗",
                    r.fellForTrap() ? "TRAP" : "",
                    r.expected(),
                    truncate(r.actual(), 26),
                    r.latencyMs());
        }
    }

    private static void printComparison(List<EvalRunner.EvalRun> runs) {
        System.out.printf("%n=== COMPARISON ===%n%n");
        System.out.printf("%-38s %-10s %-8s %-10s %s%n",
                "model", "passed", "traps", "avgScore", "avgLatencyMs");
        System.out.println("-".repeat(82));
        for (EvalRunner.EvalRun run : runs) {
            System.out.printf("%-38s %-10s %-8d %-10.2f %.0fms%n",
                    run.model(),
                    run.passed() + " / " + run.total(),
                    run.trapCount(),
                    run.avgScore(),
                    run.avgLatencyMs());
        }
    }

    private static String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, max - 1) + "…";
    }
}
