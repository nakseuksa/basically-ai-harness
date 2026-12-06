package com.harness.agent;

import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.ToolExecutionResultMessage;

import java.util.ArrayList;
import java.util.List;

/**
 * PART 3: Context engineering.
 * Holds the default system prompt and provides an `onContext` extension
 * that trims older messages to prevent context rot while preserving
 * the original task and avoiding orphaned ToolExecutionResultMessages.
 */
public final class ContextManager {
    public static final String SYSTEM_PROMPT = """
            You are a helpful assistant with access to tools.
            Use tools whenever they help you give a more accurate answer.
            When you have enough information, respond directly and concisely.
            """.strip();

    public static final int MAX_CONTEXT_MESSAGES = 20;

    private ContextManager() {}

    public static HarnessExtension trimExtension(int maxMessages) {
        return trimExtension(maxMessages, null);
    }

    public static HarnessExtension trimExtension(int maxMessages, Runnable onTrim) {
        return new HarnessExtension() {
            @Override
            public List<ChatMessage> onContext(List<ChatMessage> messages, SessionContext ctx) {
                if (messages.size() <= maxMessages || maxMessages < 2) {
                    return messages;
                }

                ChatMessage first = messages.get(0);
                int sliceStart = messages.size() - (maxMessages - 1);

                // Never start the retained window on an orphaned tool result
                while (sliceStart < messages.size()
                        && messages.get(sliceStart) instanceof ToolExecutionResultMessage) {
                    sliceStart++;
                }

                List<ChatMessage> trimmed = new ArrayList<>(maxMessages);
                trimmed.add(first);
                trimmed.addAll(messages.subList(sliceStart, messages.size()));

                if (onTrim != null) {
                    onTrim.run();
                }
                return trimmed;
            }
        };
    }
}
