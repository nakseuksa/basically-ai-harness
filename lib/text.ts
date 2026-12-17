const NUMBER_WORDS: Record<string, string> = {
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
};

const NUMBER_WORD_REGEX =
  /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/g;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Head-and-tail truncation preserving 70% head (opening clues) and 20% tail (root-cause errors).
 */
export function truncateHeadTail(text: string, maxChars: number): string {
  if (maxChars <= 0 || text.length <= maxChars) return text;
  const headLen = Math.max(1, Math.floor(maxChars * 0.7));
  const tailLen = Math.max(1, Math.floor(maxChars * 0.2));
  if (headLen + tailLen >= text.length) return text;
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n... [truncated ${omitted} chars] ...\n${text.slice(
    text.length - tailLen
  )}`;
}

/**
 * Normalize text for deterministic comparison: trim, lowercase, and map 0..20 English number words to digits.
 */
export function normalizeText(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(NUMBER_WORD_REGEX, (word) => NUMBER_WORDS[word]!);
}

/**
 * Boundary-aware token matching (AUD-029): prevents "12" from matching "2",
 * and "13" from simultaneously matching expected="3" and trap="1".
 */
export function containsToken(actual: string, target: string): boolean {
  const normActual = normalizeText(actual);
  const normTarget = normalizeText(target);
  if (!normTarget) return false;
  const startsWord = /^[\p{L}\p{N}]/u.test(normTarget);
  const endsWord = /[\p{L}\p{N}]$/u.test(normTarget);
  const prefix = startsWord ? "(?<![\\p{L}\\p{N}])" : "";
  const suffix = endsWord ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${prefix}${escapeRegExp(normTarget)}${suffix}`, "u").test(normActual);
}
