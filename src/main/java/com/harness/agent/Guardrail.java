package com.harness.agent;

import dev.langchain4j.data.message.ChatMessage;

import java.util.List;
import java.util.function.Supplier;

/**
 * PART 4: Composable deterministic guardrails.
 * Runs inside the agent lifecycle as a HarnessExtension (`onContext` + `onTurnEnd`)
 * and aborts cleanly before another LLM call is made.
 */
@FunctionalInterface
public interface Guardrail {

    record GuardrailInput(int iterations, List<ChatMessage> messages) {}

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

    // ── Individual guardrails ──────────────────────────────────────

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

    // ── Composition ────────────────────────────────────────────────

    static Guardrail combine(Guardrail... guardrails) {
        return input -> {
            for (Guardrail g : guardrails) {
                Result r = g.check(input);
                if (r instanceof Result.Tripped) {
                    return r;
                }
            }
            return Result.ok();
        };
    }

    static Guardrail defaultGuardrails() {
        return combine(maxIterations(15), maxMessages(50));
    }

    // ── Extension adapter ──────────────────────────────────────────

    static HarnessExtension asExtension(Guardrail guardrail) {
        return new HarnessExtension() {
            private void evaluate(int iterations, List<ChatMessage> messages, SessionContext ctx) {
                if (ctx.isAborted()) return;
                Result result = guardrail.check(new GuardrailInput(iterations, messages));
                if (result instanceof Result.Tripped tripped) {
                    ctx.abort(tripped.reason(), tripped.kind());
                }
            }

            @Override
            public List<ChatMessage> onContext(List<ChatMessage> messages, SessionContext ctx) {
                evaluate(ctx.completedIterations(), messages, ctx);
                return messages;
            }

            @Override
            public void onTurnEnd(int completedIterations, List<ChatMessage> messages, SessionContext ctx) {
                evaluate(completedIterations, messages, ctx);
            }
        };
    }
}
