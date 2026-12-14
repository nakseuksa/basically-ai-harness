package com.harness.agent;

/**
 * Spring AI 2.0 上下文管理起点（v02）：集中定义默认 System Prompt。
 */
public final class ContextManager {
    public static final String SYSTEM_PROMPT = """
            You are a helpful assistant with access to tools.
            Use tools whenever they help you give a more accurate answer.
            When you have enough information, respond directly and concisely.
            """.strip();

    private ContextManager() {}
}
