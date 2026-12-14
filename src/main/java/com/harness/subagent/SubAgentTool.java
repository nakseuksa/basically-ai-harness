package com.harness.subagent;

import com.harness.agent.AgentLoop;
import com.harness.agent.Guardrail;
import com.harness.agent.ToolInterceptor;
import org.springframework.ai.chat.model.ChatModel;
import org.springframework.ai.support.ToolCallbacks;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * v12 Spring AI 2.0 子智能体上下文隔离（SubAgentTool）：
 * 将只读隔离的子 AgentLoop 封装为父会话的一个普通 `@Tool("delegate_subtask")`。
 * 禁止递归委派自身、支持透传父级脱敏拦截器，且触顶护栏时保留已有调研预览（AUD-022）。
 */
public final class SubAgentTool {
    public static final String TOOL_NAME = "delegate_subtask";

    private final ChatModel subAgentModel;
    private final List<ToolCallback> restrictedTools;
    private final List<ToolInterceptor> inheritedInterceptors;
    private final int maxIterations;
    private final AtomicInteger totalSubIterations = new AtomicInteger(0);

    public SubAgentTool(ChatModel subAgentModel, List<ToolCallback> restrictedTools, int maxIterations) {
        this(subAgentModel, restrictedTools, maxIterations, List.of());
    }

    public SubAgentTool(
            ChatModel subAgentModel,
            List<ToolCallback> restrictedTools,
            int maxIterations,
            List<ToolInterceptor> inheritedInterceptors
    ) {
        this.subAgentModel = subAgentModel;
        List<ToolCallback> safeTools = List.copyOf(restrictedTools);
        boolean hasRecursive = safeTools.stream()
                .anyMatch(cb -> TOOL_NAME.equals(cb.getToolDefinition().name()));
        if (hasRecursive) {
            throw new IllegalArgumentException(
                    "Recursive sub-agent delegation is forbidden: restrictedTools must not include \"" + TOOL_NAME + "\"."
            );
        }
        this.restrictedTools = safeTools;
        this.inheritedInterceptors = inheritedInterceptors != null ? List.copyOf(inheritedInterceptors) : List.of();
        this.maxIterations = Math.max(1, maxIterations);
    }

    public List<ToolCallback> asTools() {
        return List.of(ToolCallbacks.from(this));
    }

    public int totalSubIterations() {
        return totalSubIterations.get();
    }

    @Tool(
            name = TOOL_NAME,
            description = "将只读代码调研或信息检索子任务委派给隔离的子智能体执行，仅返回精炼结论以保持主上下文整洁。"
    )
    public String delegateSubtask(@ToolParam(description = "交给子智能体的清晰调研目标") String goal) {
        AgentLoop.LoopResult subResult = AgentLoop.run(
                subAgentModel,
                goal,
                restrictedTools,
                AgentLoop.LoopOptions.builder()
                        .systemPrompt("You are a focused read-only research sub-agent. Return a concise summary with exact paths and line numbers.")
                        .toolInterceptors(inheritedInterceptors)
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
        Collections.reverse(snippets);
        return String.join("\n", snippets);
    }
}
