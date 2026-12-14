package com.harness.eval;

import java.util.List;

/**
 * PART 1: The dataset case definition.
 * Each test case pairs a prompt with the expected answer and an optional
 * common hallucination ("trap") that weaker models fall for.
 */
public record TestCase(
        String id,
        String input,
        String expected,
        String trap,
        List<String> tags
) {
    public TestCase(String id, String input, String expected, String trap, String... tags) {
        this(id, input, expected, trap, List.of(tags));
    }
}
