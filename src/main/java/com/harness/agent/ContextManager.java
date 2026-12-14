package com.harness.agent;

/**
 * 上下文管理起点（v02）：集中定义默认 System Prompt。
 * 后续在 v07 中会逐步演化出防孤儿裁剪、超长工具输出截断与历史摘要压缩。
 */
public final class ContextManager {
    public static final String SYSTEM_PROMPT = """
            You are a helpful assistant with access to tools.
            Use tools whenever they help you give a more accurate answer.
            When you have enough information, respond directly and concisely.
            """.strip();

    private ContextManager() {}
}
