package com.harness.eval;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * PART 3: The scorers.
 * Compares model output against expected output and returns 0..1.
 * Normalizes English number words ("Three" -> "3") before comparing.
 */
public final class Scorers {
    @FunctionalInterface
    public interface Scorer {
        double score(String actual, String expected);
    }

    private static final Map<String, String> NUMBER_WORDS = Map.ofEntries(
            Map.entry("zero", "0"),
            Map.entry("one", "1"),
            Map.entry("two", "2"),
            Map.entry("three", "3"),
            Map.entry("four", "4"),
            Map.entry("five", "5"),
            Map.entry("six", "6"),
            Map.entry("seven", "7"),
            Map.entry("eight", "8"),
            Map.entry("nine", "9"),
            Map.entry("ten", "10"),
            Map.entry("eleven", "11"),
            Map.entry("twelve", "12"),
            Map.entry("thirteen", "13"),
            Map.entry("fourteen", "14"),
            Map.entry("fifteen", "15"),
            Map.entry("sixteen", "16"),
            Map.entry("seventeen", "17"),
            Map.entry("eighteen", "18"),
            Map.entry("nineteen", "19"),
            Map.entry("twenty", "20")
    );

    private static final Pattern NUMBER_WORD_PATTERN = Pattern.compile(
            "\\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\\b"
    );

    private Scorers() {}

    public static String normalize(String text) {
        if (text == null) return "";
        String lower = text.trim().toLowerCase(Locale.ROOT);
        Matcher matcher = NUMBER_WORD_PATTERN.matcher(lower);
        StringBuilder out = new StringBuilder();
        while (matcher.find()) {
            matcher.appendReplacement(out, NUMBER_WORDS.get(matcher.group(1)));
        }
        matcher.appendTail(out);
        return out.toString();
    }

    /**
     * 边界感知匹配：防止 expected="2" 误匹配 "12"，或 expected="3"/trap="1" 在 "13" 上同时命中。
     */
    public static boolean containsToken(String actual, String target) {
        String normActual = normalize(actual);
        String normTarget = normalize(target);
        if (normTarget.isEmpty()) {
            return false;
        }
        String prefix = Character.isLetterOrDigit(normTarget.charAt(0)) ? "(?<![\\p{L}\\p{N}])" : "";
        String suffix = Character.isLetterOrDigit(normTarget.charAt(normTarget.length() - 1)) ? "(?![\\p{L}\\p{N}])" : "";
        return Pattern.compile(prefix + Pattern.quote(normTarget) + suffix).matcher(normActual).find();
    }

    public static double exactMatch(String actual, String expected) {
        return normalize(actual).equals(normalize(expected)) ? 1.0 : 0.0;
    }

    public static double contains(String actual, String expected) {
        return containsToken(actual, expected) ? 1.0 : 0.0;
    }

    public static double keywords(String actual, List<String> expectedKeywords) {
        if (expectedKeywords == null || expectedKeywords.isEmpty()) return 0.0;
        long hits = expectedKeywords.stream()
                .filter(k -> containsToken(actual, k))
                .count();
        return (double) hits / expectedKeywords.size();
    }
}
