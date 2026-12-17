import { extractPartialFindings } from "../../audit/index.js";
import type { TaskExecutionResult } from "../exec/executor.js";

/**
 * Bounded IPC report formatter for parent <- child sub-agent handoff (AUD-022).
 * Preserves recent valid tool findings whenever a child is stopped early by guardrails/timeout.
 */
export function formatSubAgentReport(
  subResult: TaskExecutionResult,
  maxPartialFindings: number = 2
): string {
  const partial =
    subResult.stoppedBy === "guardrail" ||
    subResult.stoppedBy === "timeout" ||
    subResult.stoppedBy === "cancelled"
      ? extractPartialFindings(subResult.trace, maxPartialFindings)
      : "";
  return `[SubAgent Report | ${subResult.iterations} steps | stoppedBy=${subResult.stoppedBy}]\n${subResult.answer}${partial}`;
}
