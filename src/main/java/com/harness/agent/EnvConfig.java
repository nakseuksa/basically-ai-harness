package com.harness.agent;

import io.github.cdimascio.dotenv.Dotenv;

/**
 * Loads configuration from environment variables with `.env` fallback.
 */
public final class EnvConfig {
    private static final Dotenv DOTENV = Dotenv.configure()
            .ignoreIfMissing()
            .ignoreIfMalformed()
            .load();

    private EnvConfig() {}

    public static String get(String key) {
        String env = System.getenv(key);
        if (env != null && !env.isBlank()) {
            return env;
        }
        String fileVal = DOTENV.get(key);
        return (fileVal != null && !fileVal.isBlank()) ? fileVal : null;
    }

    public static String getOrDefault(String key, String defaultValue) {
        String value = get(key);
        return value != null ? value : defaultValue;
    }
}
