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
            Map.entry("twelve", "12")
    );

    private static final Pattern NUMBER_WORD_PATTERN = Pattern.compile(
            "\\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b"
    );

    private Scorers() {}

    static String normalize(String text) {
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

    public static double exactMatch(String actual, String expected) {
        return normalize(actual).equals(normalize(expected)) ? 1.0 : 0.0;
    }

    public static double contains(String actual, String expected) {
        return normalize(actual).contains(normalize(expected)) ? 1.0 : 0.0;
    }

    public static double keywords(String actual, List<String> expectedKeywords) {
        if (expectedKeywords == null || expectedKeywords.isEmpty()) return 0.0;
        String text = normalize(actual);
        long hits = expectedKeywords.stream()
                .filter(k -> text.contains(normalize(k)))
                .count();
        return (double) hits / expectedKeywords.size();
    }
}
