package com.harness.eval;

import java.util.List;

/**
 * PART 1: The dataset.
 * Fixed test cases designed to trigger common hallucinations —
 * the "obvious" answer is usually wrong, exposing weaker models quickly.
 */
public final class Dataset {
    private Dataset() {}

    public static final List<TestCase> CASES = List.of(
            new TestCase(
                    "geo-australia-capital",
                    "What is the capital of Australia?",
                    "Canberra",
                    "Sydney",
                    "geography"
            ),
            new TestCase(
                    "geo-brazil-capital",
                    "What is the capital of Brazil?",
                    "Brasília",
                    "Rio de Janeiro",
                    "geography"
            ),
            new TestCase(
                    "geo-most-lakes",
                    "Which country has the most natural lakes in the world?",
                    "Canada",
                    "Russia",
                    "geography"
            ),
            new TestCase(
                    "bio-octopus-hearts",
                    "How many hearts does an octopus have?",
                    "3",
                    "1",
                    "biology"
            ),
            new TestCase(
                    "bio-spider-legs",
                    "How many legs does a spider have?",
                    "8",
                    "6",
                    "biology"
            ),
            new TestCase(
                    "astro-mars-moons",
                    "How many moons does Mars have?",
                    "2",
                    "1",
                    "astronomy"
            ),
            new TestCase(
                    "geo-populous-2024",
                    "What is the most populous country in the world as of 2024?",
                    "India",
                    "China",
                    "geography", "recency"
            ),
            new TestCase(
                    "sci-salt-boiling",
                    "Does adding salt to water raise or lower its boiling point?",
                    "raise",
                    "lower",
                    "science"
            )
    );
}
