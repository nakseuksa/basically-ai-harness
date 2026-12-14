package com.harness.agent;

import io.github.cdimascio.dotenv.Dotenv;

/**
 * 从系统环境变量读取配置，并自动回退读取项目根目录的 `.env` 文件。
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
            return env.trim();
        }
        String fileVal = DOTENV.get(key);
        return (fileVal != null && !fileVal.isBlank()) ? fileVal.trim() : null;
    }

    public static String getOrDefault(String key, String defaultValue) {
        String value = get(key);
        return value != null ? value : defaultValue;
    }
}
