import { containsToken, normalizeText } from "../../lib/index.js";

export type ScorerFn = (actual: string, expected: string) => number;

export function scoreExactMatch(actual: string, expected: string): number {
  return normalizeText(actual) === normalizeText(expected) ? 1 : 0;
}

export function scoreContains(actual: string, expected: string): number {
  return containsToken(actual, expected) ? 1 : 0;
}

export function scoreKeywords(actual: string, keywords: readonly string[]): number {
  if (keywords.length === 0) return 0;
  const hits = keywords.filter((k) => containsToken(actual, k)).length;
  return hits / keywords.length;
}
