// ─────────────────────────────────────────────
// PART 3: The scorers
//
// A scorer takes the model's output and the
// expected output, and returns 0 (wrong) or 1
// (correct). Partial credit is also fine.
// ─────────────────────────────────────────────

export type ScorerFn = (actual: string, expected: string) => number;

// Map English number words (0..20) to digits so "Three" and "3" are treated as equal.
const NUMBER_WORDS: Record<string, string> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4",
  five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  ten: "10", eleven: "11", twelve: "12", thirteen: "13",
  fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17",
  eighteen: "18", nineteen: "19", twenty: "20",
};

const NUMBER_WORD_REGEX =
  /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/g;

export function normalize(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(NUMBER_WORD_REGEX, (word) => NUMBER_WORDS[word]!);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 边界感知匹配（AUD-029）：防止 expected="2" 误判 "12"，或 "13" 同时命中 expected="3" 与 trap="1"。
 */
export function containsToken(actual: string, target: string): boolean {
  const normActual = normalize(actual);
  const normTarget = normalize(target);
  if (!normTarget) return false;
  const startsWord = /^[\p{L}\p{N}]/u.test(normTarget);
  const endsWord = /[\p{L}\p{N}]$/u.test(normTarget);
  const prefix = startsWord ? "(?<![\\p{L}\\p{N}])" : "";
  const suffix = endsWord ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${prefix}${escapeRegExp(normTarget)}${suffix}`, "u").test(normActual);
}

// Pass only if output exactly equals expected
export function scoreExactMatch(actual: string, expected: string): number {
  return normalize(actual) === normalize(expected) ? 1 : 0;
}

// Pass if output contains expected as a standalone token — prevents "12" matching "2"
export function scoreContains(actual: string, expected: string): number {
  return containsToken(actual, expected) ? 1 : 0;
}

// Partial credit: what fraction of keywords appear in the output?
export function scoreKeywords(actual: string, keywords: string[]): number {
  if (keywords.length === 0) return 0;
  const hits = keywords.filter((k) => containsToken(actual, k)).length;
  return hits / keywords.length;
}
