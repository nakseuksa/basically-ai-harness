package com.harness.eval;

import com.harness.agent.EnvConfig;

import java.util.Arrays;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

/**
 * PART 5: Eval Harness 命令行入口（`./gradlew runEval`）。
 * 使用 Java 21 虚拟线程并发评测多个模型并输出横向对比表。
 * 可通过环境变量 `EVAL_MODELS`（逗号分隔）或 `MODEL` 自定义待测模型列表。
 */
public final class EvalMain {
    private static final List<String> DEFAULT_MODELS = List.of(
            "ibm-granite/granite-4.0-h-micro",
            "anthropic/claude-haiku-4-5",
            "arcee-ai/trinity-large-preview:free"
    );

    public static void main(String[] args) throws Exception {
        List<String> models = resolveModels();
        List<EvalRunner.EvalRun> runs;
        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Callable<EvalRunner.EvalRun>> tasks = models.stream()
                    .<Callable<EvalRunner.EvalRun>>map(modelId -> () -> EvalRunner.runEval(
                            Dataset.CASES,
                            modelId,
                            EvalModel.create(modelId),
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

    private static List<String> resolveModels() {
        String customList = EnvConfig.get("EVAL_MODELS");
        if (customList != null) {
            return Arrays.stream(customList.split(","))
                    .map(String::trim)
                    .filter(s -> !s.isEmpty())
                    .toList();
        }
        String singleModel = EnvConfig.get("MODEL");
        if (singleModel != null) {
            return List.of(singleModel);
        }
        return DEFAULT_MODELS;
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
