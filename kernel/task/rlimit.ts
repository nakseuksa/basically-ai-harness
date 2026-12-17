import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { KernelError } from "../../lib/errno.js";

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

function assertValidLimit(
  name: string,
  value: number,
  minValue: number,
  requireInteger: boolean = true
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < minValue ||
    (requireInteger && !Number.isInteger(value))
  ) {
    throw new KernelError(
      "EINVAL",
      `Invalid resource limit "${name}": expected finite ${
        requireInteger ? "integer " : ""
      }>= ${minValue}, got ${String(value)}.`
    );
  }
  return value;
}

function validateResourceLimits(limits: ResourceLimits): ResourceLimits {
  assertValidLimit("maxIterations", limits.maxIterations, 1);
  assertValidLimit("maxMessages", limits.maxMessages, 1);
  assertValidLimit("maxConsecutiveToolErrors", limits.maxConsecutiveToolErrors, 1);
  assertValidLimit("maxSubagentDepth", limits.maxSubagentDepth, 0);
  if (limits.timeoutMs !== undefined) {
    assertValidLimit("timeoutMs", limits.timeoutMs, 1, false);
  }
  return limits;
}

export function createResourceLimits(
  overrides: Partial<ResourceLimits> = {}
): ResourceLimits {
  return validateResourceLimits({
    maxIterations: overrides.maxIterations ?? DEFAULT_RESOURCE_LIMITS.maxIterations,
    maxMessages: overrides.maxMessages ?? DEFAULT_RESOURCE_LIMITS.maxMessages,
    maxConsecutiveToolErrors:
      overrides.maxConsecutiveToolErrors ??
      DEFAULT_RESOURCE_LIMITS.maxConsecutiveToolErrors,
    maxSubagentDepth:
      overrides.maxSubagentDepth ?? DEFAULT_RESOURCE_LIMITS.maxSubagentDepth,
    timeoutMs: overrides.timeoutMs,
  });
}

/**
 * Monotonic limit inheritance (analogous to Linux RLIMIT hard ceiling):
 * child limits can only tighten relative to parent limits, never expand.
 */
export function inheritLimits(
  parent: ResourceLimits,
  overrides: Partial<ResourceLimits> = {}
): ResourceLimits {
  validateResourceLimits(parent);

  const minBound = (name: string, parentVal: number, overrideVal: number | undefined, minValue: number) => {
    if (overrideVal === undefined) return parentVal;
    assertValidLimit(name, overrideVal, minValue);
    return Math.min(parentVal, overrideVal);
  };

  const nextDepthBudget = Math.max(0, parent.maxSubagentDepth - 1);
  if (overrides.timeoutMs !== undefined) {
    assertValidLimit("timeoutMs", overrides.timeoutMs, 1, false);
  }
  const timeoutMs =
    parent.timeoutMs !== undefined && overrides.timeoutMs !== undefined
      ? Math.min(parent.timeoutMs, overrides.timeoutMs)
      : overrides.timeoutMs ?? parent.timeoutMs;

  return validateResourceLimits({
    maxIterations: minBound("maxIterations", parent.maxIterations, overrides.maxIterations, 1),
    maxMessages: minBound("maxMessages", parent.maxMessages, overrides.maxMessages, 1),
    maxConsecutiveToolErrors: minBound(
      "maxConsecutiveToolErrors",
      parent.maxConsecutiveToolErrors,
      overrides.maxConsecutiveToolErrors,
      1
    ),
    maxSubagentDepth: minBound(
      "maxSubagentDepth",
      nextDepthBudget,
      overrides.maxSubagentDepth,
      0
    ),
    timeoutMs,
  });
}

export function evaluateResourceLimits(
  limits: ResourceLimits,
  usage: ResourceUsage
): LimitCheckResult {
  if (
    !Number.isFinite(limits.maxIterations) ||
    limits.maxIterations < 1 ||
    usage.iterations >= limits.maxIterations
  ) {
    return {
      ok: false,
      kind: "guardrail",
      reason: `Guardrail: reached iteration limit (${limits.maxIterations})`,
    };
  }
  if (
    !Number.isFinite(limits.maxMessages) ||
    limits.maxMessages < 1 ||
    usage.messages.length > limits.maxMessages
  ) {
    return {
      ok: false,
      kind: "guardrail",
      reason: `Guardrail: context too large (${usage.messages.length} messages)`,
    };
  }
  if (
    !Number.isFinite(limits.maxConsecutiveToolErrors) ||
    limits.maxConsecutiveToolErrors < 1 ||
    usage.consecutiveToolErrors >= limits.maxConsecutiveToolErrors
  ) {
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
