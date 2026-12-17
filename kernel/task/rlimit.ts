import type { AgentMessage } from "@earendil-works/pi-agent-core";

export interface ResourceLimits {
  readonly maxIterations: number;
  readonly maxMessages: number;
  readonly maxConsecutiveToolErrors: number;
  readonly maxSubagentDepth: number;
  readonly timeoutMs?: number;
}

export const DEFAULT_RESOURCE_LIMITS: ResourceLimits = {
  maxIterations: 15,
  maxMessages: 50,
  maxConsecutiveToolErrors: 5,
  maxSubagentDepth: 1,
};

export interface ResourceUsage {
  readonly iterations: number;
  readonly messages: readonly AgentMessage[];
  readonly consecutiveToolErrors: number;
}

export type LimitCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind: "guardrail" | "success";
      readonly reason: string;
    };

export type LimitRuleFn = (usage: ResourceUsage) => LimitCheckResult;

export function createResourceLimits(
  overrides: Partial<ResourceLimits> = {}
): ResourceLimits {
  return {
    maxIterations: overrides.maxIterations ?? DEFAULT_RESOURCE_LIMITS.maxIterations,
    maxMessages: overrides.maxMessages ?? DEFAULT_RESOURCE_LIMITS.maxMessages,
    maxConsecutiveToolErrors:
      overrides.maxConsecutiveToolErrors ??
      DEFAULT_RESOURCE_LIMITS.maxConsecutiveToolErrors,
    maxSubagentDepth:
      overrides.maxSubagentDepth ?? DEFAULT_RESOURCE_LIMITS.maxSubagentDepth,
    timeoutMs: overrides.timeoutMs,
  };
}

/**
 * Monotonic limit inheritance (analogous to Linux RLIMIT hard ceiling):
 * child limits can only tighten relative to parent limits, never expand.
 */
export function inheritLimits(
  parent: ResourceLimits,
  overrides: Partial<ResourceLimits> = {}
): ResourceLimits {
  const minPos = (a: number, b?: number) =>
    b === undefined ? a : Math.min(a, Math.max(0, b));

  const nextDepthBudget = Math.max(0, parent.maxSubagentDepth - 1);
  const timeoutMs =
    parent.timeoutMs !== undefined && overrides.timeoutMs !== undefined
      ? Math.min(parent.timeoutMs, overrides.timeoutMs)
      : overrides.timeoutMs ?? parent.timeoutMs;

  return {
    maxIterations: minPos(parent.maxIterations, overrides.maxIterations),
    maxMessages: minPos(parent.maxMessages, overrides.maxMessages),
    maxConsecutiveToolErrors: minPos(
      parent.maxConsecutiveToolErrors,
      overrides.maxConsecutiveToolErrors
    ),
    maxSubagentDepth: minPos(nextDepthBudget, overrides.maxSubagentDepth),
    timeoutMs,
  };
}

export function evaluateResourceLimits(
  limits: ResourceLimits,
  usage: ResourceUsage
): LimitCheckResult {
  if (usage.iterations >= limits.maxIterations) {
    return {
      ok: false,
      kind: "guardrail",
      reason: `Guardrail: reached iteration limit (${limits.maxIterations})`,
    };
  }
  if (usage.messages.length > limits.maxMessages) {
    return {
      ok: false,
      kind: "guardrail",
      reason: `Guardrail: context too large (${usage.messages.length} messages)`,
    };
  }
  if (usage.consecutiveToolErrors >= limits.maxConsecutiveToolErrors) {
    return {
      ok: false,
      kind: "guardrail",
      reason: `Guardrail: circuit breaker tripped after ${usage.consecutiveToolErrors} consecutive tool errors`,
    };
  }
  return { ok: true };
}

export function combineLimitRules(...rules: LimitRuleFn[]): LimitRuleFn {
  return (usage) => {
    for (const rule of rules) {
      const res = rule(usage);
      if (!res.ok) return res;
    }
    return { ok: true };
  };
}
