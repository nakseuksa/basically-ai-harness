package com.harness.agent;

import dev.langchain4j.data.message.ChatMessage;

import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * v08 确定性可组合护栏（Guardrail）：
 * 将安全预算、连错熔断与目标达成提前终止写成确定性的纯函数，
 * 通过 `Guardrail.asExtension(...)` 挂载到会话生命周期（onContext + onTurnEnd），
 * 在触发的瞬间立即刹停，零多余 LLM 请求。
 */
@FunctionalInterface
public interface Guardrail {

    record GuardrailInput(int iterations, List<ChatMessage> messages, int consecutiveToolErrors) {}

    record UpvotedStory(String id, String title, Integer rank) {}

    sealed interface Result permits Result.Ok, Result.Tripped {
        record Ok() implements Result {}

        record Tripped(String reason, HarnessExtension.AbortKind kind) implements Result {}

        static Result ok() {
            return new Ok();
        }

        static Result guardrail(String reason) {
            return new Tripped(reason, HarnessExtension.AbortKind.GUARDRAIL);
        }

        static Result success(String reason) {
            return new Tripped(reason, HarnessExtension.AbortKind.SUCCESS);
        }
    }

    Result check(GuardrailInput input);

    // ── 内置确定性护栏 ──────────────────────────────────────────────

    static Guardrail maxIterations(int limit) {
        return input -> input.iterations() >= limit
                ? Result.guardrail("Guardrail: reached iteration limit (" + limit + ")")
                : Result.ok();
    }

    static Guardrail maxMessages(int limit) {
        return input -> input.messages().size() > limit
                ? Result.guardrail("Guardrail: context too large (" + input.messages().size() + " messages)")
                : Result.ok();
    }

    static Guardrail maxConsecutiveToolErrors(int limit) {
        return input -> input.consecutiveToolErrors() >= limit
                ? Result.guardrail("Guardrail: circuit breaker tripped after "
                + input.consecutiveToolErrors() + " consecutive tool errors")
                : Result.ok();
    }

    static Guardrail stopWhen(BooleanSupplier goalReached, Supplier<String> reasonSupplier) {
        return input -> goalReached.getAsBoolean()
                ? Result.success(reasonSupplier.get())
                : Result.ok();
    }

    static Guardrail stopAfterUpvote(Supplier<UpvotedStory> getUpvotedStory) {
        return input -> {
            UpvotedStory story = getUpvotedStory.get();
            if (story != null) {
                String info = (story.title() != null && story.rank() != null)
                        ? "\"" + story.title() + "\" (rank " + story.rank() + ")"
                        : "story ID " + story.id();
                return Result.success("Successfully upvoted " + info);
            }
            return Result.ok();
        };
    }

    // ── 组合器 ──────────────────────────────────────────────────────

    static Guardrail combine(Guardrail... guardrails) {
        return input -> {
            for (Guardrail g : guardrails) {
                if (g == null) continue;
                Result r = g.check(input);
                if (r instanceof Result.Tripped) {
                    return r;
                }
            }
            return Result.ok();
        };
    }

    static Guardrail defaultGuardrails() {
        return combine(
                maxIterations(15),
                maxMessages(50),
                maxConsecutiveToolErrors(5)
        );
    }

    // ── HarnessExtension 适配器 ─────────────────────────────────────

    /**
     * 将护栏挂载到 `onContext`（位于用户 Compaction 之后、兜底 Trim 与模型调用之前）：
     *  - 若上一轮已经给出无工具调用的最终回答，循环已自然退出，绝不会误吞正确答案（AUD-006）
     *  - 若上一轮执行了工具，下一轮发请求前立即在 onContext 刹停，保证零多余大模型调用
     *  - 位于 Trim 之前，因此 `maxMessages` 始终观测未裁剪的真实工作集，不再被小窗口静默遮蔽（AUD-007）
     */
    static HarnessExtension asExtension(Guardrail guardrail) {
        return new HarnessExtension() {
            @Override
            public List<ChatMessage> onContext(List<ChatMessage> messages, SessionContext ctx) {
                if (ctx.isAborted()) {
                    return messages;
                }
                Result result = guardrail.check(
                        new GuardrailInput(ctx.completedIterations(), messages, ctx.consecutiveToolErrors())
                );
                if (result instanceof Result.Tripped tripped) {
                    ctx.abort(tripped.reason(), tripped.kind());
                }
                return messages;
            }
        };
    }
}
