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
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * v08 Spring AI 2.0 可组合护栏（Guardrail），通过 `asAdvisor` 适配为内层 `CallAdvisor`：
 * 触发时直接短路 `CallAdvisorChain` 并返回不含工具调用的合成 AssistantMessage，
 * 令 `ToolCallingAdvisor` 优雅退出且绝不再多发一次 LLM 请求。
 */
@FunctionalInterface
public interface Guardrail {

    enum AbortKind {
        GUARDRAIL,
        SUCCESS
    }

    int GUARDRAIL_ADVISOR_ORDER = ToolCallingAdvisor.DEFAULT_ORDER + 150;
    String SYNTHETIC_GUARDRAIL_KEY = "harness.guardrail.synthetic";

    record GuardrailInput(int iterations, List<Message> messages, int consecutiveToolErrors) {}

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
        return combine(maxIterations(15), maxMessages(50), maxConsecutiveToolErrors(5));
    }

    static CallAdvisor asAdvisor(
            Guardrail guardrail,
            AtomicInteger completedIterations,
            AtomicInteger consecutiveToolErrors,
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

                Result result = guardrail.check(new GuardrailInput(
                        completedIterations.get(),
                        nonSystem,
                        consecutiveToolErrors.get()
                ));
                if (result instanceof Result.Tripped tripped) {
                    if (onTrip != null) {
                        onTrip.accept(tripped.reason(), tripped.kind());
                    }
                    AssistantMessage syntheticMsg = AssistantMessage.builder()
                            .content(tripped.reason())
                            .properties(java.util.Map.of(SYNTHETIC_GUARDRAIL_KEY, Boolean.TRUE))
                            .build();
                    ChatResponse synthetic = new ChatResponse(
                            List.of(new Generation(syntheticMsg))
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
