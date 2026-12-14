import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export type GuardrailInput = {
  iterations: number;
  messages: AgentMessage[];
  consecutiveToolErrors: number;
};

export type GuardrailResult =
  | { ok: true }
  | { ok: false; reason: string; kind?: "guardrail" | "success" };

export type GuardrailFn = (input: GuardrailInput) => GuardrailResult;

export const maxIterations =
  (limit: number): GuardrailFn =>
  ({ iterations }) =>
    iterations >= limit
      ? {
          ok: false,
          kind: "guardrail",
          reason: `Guardrail: reached iteration limit (${limit})`,
        }
      : { ok: true };

export const maxMessages =
  (limit: number): GuardrailFn =>
  ({ messages }) =>
    messages.length > limit
      ? {
          ok: false,
          kind: "guardrail",
          reason: `Guardrail: context too large (${messages.length} messages)`,
        }
      : { ok: true };

export const maxConsecutiveToolErrors =
  (limit: number): GuardrailFn =>
  ({ consecutiveToolErrors }) =>
    consecutiveToolErrors >= limit
      ? {
          ok: false,
          kind: "guardrail",
          reason: `Guardrail: circuit breaker tripped after ${consecutiveToolErrors} consecutive tool errors`,
        }
      : { ok: true };

export const stopAfterUpvote =
  (
    getUpvotedStory: () => { id: string; title?: string; rank?: number } | null
  ): GuardrailFn =>
  () => {
    const story = getUpvotedStory();
    if (story) {
      const storyInfo =
        story.title && story.rank
          ? `"${story.title}" (rank ${story.rank})`
          : `story ID ${story.id}`;
      return {
        ok: false,
        kind: "success",
        reason: `Successfully upvoted ${storyInfo}`,
      };
    }
    return { ok: true };
  };

export function combineGuardrails(...fns: GuardrailFn[]): GuardrailFn {
  return (input) => {
    for (const check of fns) {
      const result = check(input);
      if (!result.ok) return result;
    }
    return { ok: true };
  };
}

export const defaultGuardrails = combineGuardrails(
  maxIterations(15),
  maxMessages(50),
  maxConsecutiveToolErrors(5)
);

export function createGuardrailsExtension(
  guardrail: GuardrailFn,
  onTrip?: (reason: string, kind: "guardrail" | "success") => void
): ExtensionFactory {
  return (pi) => {
    let completedIterations = 0;
    let consecutiveToolErrors = 0;
    let tripped = false;

    const evaluate = (messages: AgentMessage[], abort: () => void) => {
      if (tripped) return;
      const result = guardrail({
        iterations: completedIterations,
        messages,
        consecutiveToolErrors,
      });
      if (!result.ok) {
        tripped = true;
        onTrip?.(result.reason, result.kind ?? "guardrail");
        abort();
      }
    };

    pi.on("tool_result", (event) => {
      if (event.isError) {
        consecutiveToolErrors += 1;
      } else {
        consecutiveToolErrors = 0;
      }
      return undefined;
    });

    pi.on("context", (event, ctx) => {
      evaluate(event.messages, () => ctx.abort());
    });

    pi.on("turn_end", (event, ctx) => {
      completedIterations += 1;
      // AUD-006：本轮模型没有调用任何工具，已给出最终文本答案即将自然退出，
      // 绝不让预算类护栏（如 maxIterations）吞掉正确答案。
      if (event.toolResults.length === 0) {
        return;
      }
      evaluate(event.context.contextMessages, () => ctx.abort());
    });
  };
}
