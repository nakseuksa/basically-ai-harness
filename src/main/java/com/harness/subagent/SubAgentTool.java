package com.harness.subagent;

import com.harness.agent.AgentLoop;
import com.harness.agent.Guardrail;
import com.harness.agent.HarnessExtension;
import com.harness.agent.ToolDefinition;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.model.chat.ChatModel;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * v12 子智能体上下文隔离（Sub-Agent Context Isolation）：
 * 将一个只读探索子 Agent 封装成主会话的一个普通工具 `delegate_subtask`。
 *
 * 核心价值：
 *  - 子 Agent 在独立会话中执行大量高噪音的 `list_files` / `grep_search` / `read_file`；
 *  - 主 Agent 只接收子 Agent 提炼后的简短结论，主对话上下文绝不被几十条原始搜索结果污染；
 *  - 禁止将 `delegate_subtask` 再次注入子工具白名单（防无限递归），支持透传脱敏等父扩展，
 *    且子 Agent 触顶护栏时保留已有调研工具预览避免成果全失（AUD-022）。
 */
public final class SubAgentTool {
    public static final String TOOL_NAME = "delegate_subtask";

    private final ChatModel subAgentModel;
    private final List<ToolDefinition> restrictedTools;
    private final List<HarnessExtension> inheritedExtensions;
    private final int maxIterations;
    private final AtomicInteger totalSubIterations = new AtomicInteger(0);

    public SubAgentTool(ChatModel subAgentModel, List<ToolDefinition> restrictedTools, int maxIterations) {
        this(subAgentModel, restrictedTools, maxIterations, List.of());
    }

    public SubAgentTool(
            ChatModel subAgentModel,
            List<ToolDefinition> restrictedTools,
            int maxIterations,
            List<HarnessExtension> inheritedExtensions
    ) {
        this.subAgentModel = subAgentModel;
        List<ToolDefinition> safeTools = List.copyOf(restrictedTools);
        boolean hasRecursive = safeTools.stream().anyMatch(t -> TOOL_NAME.equals(t.name()));
        if (hasRecursive) {
            throw new IllegalArgumentException(
                    "Recursive sub-agent delegation is forbidden: restrictedTools must not include \"" + TOOL_NAME + "\"."
            );
        }
        this.restrictedTools = safeTools;
        this.inheritedExtensions = inheritedExtensions != null ? List.copyOf(inheritedExtensions) : List.of();
        this.maxIterations = Math.max(1, maxIterations);
    }

    public List<ToolDefinition> asTools() {
        return ToolDefinition.fromAnnotated(this);
    }

    public int totalSubIterations() {
        return totalSubIterations.get();
    }

    @Tool(
            name = TOOL_NAME,
            value = "将只读代码调研或信息检索子任务委派给隔离的子智能体执行，仅返回精炼结论以保持主上下文整洁。"
    )
    public String delegateSubtask(@P("交给子智能体的清晰调研目标") String goal) {
        AgentLoop.LoopResult subResult = AgentLoop.run(
                subAgentModel,
                goal,
                restrictedTools,
                AgentLoop.LoopOptions.builder()
                        .systemPrompt("""
                                You are a focused read-only research sub-agent.
                                Use your tools to gather facts thoroughly, then return a concise summary with exact file paths and line numbers.
                                """.strip())
                        .extensions(inheritedExtensions)
                        .guardrails(Guardrail.combine(
                                Guardrail.maxIterations(maxIterations),
                                Guardrail.maxMessages(20),
                                Guardrail.maxConsecutiveToolErrors(3)
                        ))
                        .build()
        );
        totalSubIterations.addAndGet(subResult.iterations());

        StringBuilder report = new StringBuilder();
        report.append("[SubAgent Report | ")
                .append(subResult.iterations())
                .append(" steps | stoppedBy=")
                .append(subResult.stoppedBy())
                .append("]\n")
                .append(subResult.answer());

        if (subResult.stoppedBy() == AgentLoop.StoppedBy.GUARDRAIL) {
            String partial = summarizePartialFindings(subResult.trace());
            if (!partial.isEmpty()) {
                report.append("\n\n[Partial Findings Before Guardrail Stop]\n").append(partial);
            }
        }
        return report.toString();
    }

    private static String summarizePartialFindings(List<AgentLoop.LoopIteration> trace) {
        List<String> snippets = new ArrayList<>();
        for (int i = trace.size() - 1; i >= 0 && snippets.size() < 2; i--) {
            List<AgentLoop.ToolEvent> events = trace.get(i).toolEvents();
            for (int j = events.size() - 1; j >= 0 && snippets.size() < 2; j--) {
                AgentLoop.ToolEvent ev = events.get(j);
                if (!ev.isError() && ev.result() != null && !ev.result().isBlank()) {
                    String preview = ev.result().replace('\n', ' ').trim();
                    if (preview.length() > 160) {
                        preview = preview.substring(0, 160) + "...";
                    }
                    snippets.add("- " + ev.tool() + ": " + preview);
                }
            }
        }
        java.util.Collections.reverse(snippets);
        return String.join("\n", snippets);
    }
}
