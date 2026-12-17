import type { TurnAuditRecord } from "./types.js";

/**
 * AUD-015: Compress recent tool trajectory into a compact diagnostic summary
 * injected into the next supervised retry attempt.
 */
export function summarizeTrace(
  trace: readonly TurnAuditRecord[],
  maxEvents: number = 6
): string {
  const allEvents = trace.flatMap((iter) =>
    iter.toolEvents.map((e) => ({ iter: iter.index, ...e }))
  );
  if (allEvents.length === 0) {
    return "(no tools were called)";
  }
  const recent = allEvents.slice(-maxEvents);
  return recent
    .map((e) => {
      const compactArgs = JSON.stringify(e.args).slice(0, 80);
      const compactRes = e.result.replace(/\s+/g, " ").trim().slice(0, 120);
      const errTag = e.isError ? " [ERROR]" : "";
      return `- Turn ${e.iter}: ${e.tool}(${compactArgs})${errTag} => ${compactRes}`;
    })
    .join("\n");
}

/**
 * AUD-022: Extract recent non-error tool findings when a sub-agent is stopped
 * by a guardrail so investigative work is not completely lost.
 */
export function extractPartialFindings(
  trace: readonly TurnAuditRecord[],
  maxFindings: number = 2
): string {
  const findings = trace
    .flatMap((iter) => iter.toolEvents)
    .filter((e) => !e.isError && e.result.trim().length > 0)
    .slice(-maxFindings)
    .map((e) => `- ${e.tool}: ${e.result.trim().slice(0, 300)}`);
  return findings.length > 0
    ? `\n[Partial findings before guardrail stop]\n${findings.join("\n")}`
    : "";
}
