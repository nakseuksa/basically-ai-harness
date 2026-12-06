package com.harness.agent;

import org.springframework.ai.chat.client.ChatClientRequest;
import org.springframework.ai.chat.client.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.ToolCallingAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisorChain;
import org.springframework.ai.chat.messages.AssistantMessage;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.model.ChatResponse;
import org.springframework.ai.chat.model.Generation;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BiConsumer;
import java.util.function.Supplier;

/**
 * PART 4: Composable deterministic guardrails adapted into a Spring AI `CallAdvisor`.
 *
 * Runs INSIDE Spring AI's `ToolCallingAdvisor` loop (`order = DEFAULT_ORDER + 100`)
 * right before every LLM call. When tripped, it short-circuits the `CallAdvisorChain`
 * and returns a synthetic plain `AssistantMessage` (without tool calls), causing
 * `ToolCallingAdvisor` to exit cleanly with ZERO extra LLM requests!
 */
@FunctionalInterface
public interface Guardrail {

    enum AbortKind {
        GUARDRAIL,
        SUCCESS
    }

    int GUARDRAIL_ADVISOR_ORDER = ToolCallingAdvisor.DEFAULT_ORDER + 100;

    record GuardrailInput(int iterations, List<Message> messages) {}

    record UpvotedStory(String id, String title, Integer rank) {}

    sealed interface Result permits Result.Ok, Result.Tripped {
        record Ok() implements Result {}

        record Tripped(String reason, AbortKind kind) implements Result {}

        static Result ok() {
            return new Ok();
        }

        static Result guardrail(String reason) {
            return new Tripped(reason, AbortKind.GUARDRAIL);
        }

        static Result success(String reason) {
            return new Tripped(reason, AbortKind.SUCCESS);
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

    // ── Spring AI CallAdvisor adapter ──────────────────────────────

    static CallAdvisor asAdvisor(
            Guardrail guardrail,
            AtomicInteger completedIterations,
            BiConsumer<String, AbortKind> onTrip
    ) {
        return new CallAdvisor() {
            @Override
            public String getName() {
                return "HarnessGuardrailAdvisor";
            }

            @Override
            public int getOrder() {
                return GUARDRAIL_ADVISOR_ORDER;
            }

            @Override
            public ChatClientResponse adviseCall(ChatClientRequest request, CallAdvisorChain chain) {
                List<Message> nonSystem = request.prompt().getInstructions().stream()
                        .filter(m -> !(m instanceof SystemMessage))
                        .toList();

                Result result = guardrail.check(new GuardrailInput(completedIterations.get(), nonSystem));
                if (result instanceof Result.Tripped tripped) {
                    if (onTrip != null) {
                        onTrip.accept(tripped.reason(), tripped.kind());
                    }
                    // Short-circuit: return a plain AssistantMessage (no tool calls) without calling ChatModel
                    ChatResponse synthetic = new ChatResponse(
                            List.of(new Generation(new AssistantMessage(tripped.reason())))
                    );
                    return ChatClientResponse.builder()
                            .chatResponse(synthetic)
                            .context(request.context())
                            .build();
                }

                ChatClientResponse response = chain.nextCall(request);
                completedIterations.incrementAndGet();
                return response;
            }
        };
    }
}
