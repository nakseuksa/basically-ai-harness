package com.harness.agent;

import org.springframework.ai.chat.client.ChatClientRequest;
import org.springframework.ai.chat.client.ChatClientResponse;
import org.springframework.ai.chat.client.advisor.ToolCallingAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisor;
import org.springframework.ai.chat.client.advisor.api.CallAdvisorChain;
import org.springframework.ai.chat.messages.Message;
import org.springframework.ai.chat.messages.SystemMessage;
import org.springframework.ai.chat.messages.ToolResponseMessage;
import org.springframework.ai.chat.prompt.Prompt;

import java.util.ArrayList;
import java.util.List;

/**
 * PART 3: Context engineering via a Spring AI 2.0 `CallAdvisor`.
 *
 * Placed INSIDE the recursive `ToolCallingAdvisor` loop (`order > ToolCallingAdvisor.DEFAULT_ORDER`),
 * so it trims older conversation messages before EVERY LLM call while preserving:
 *  - All SystemMessages
 *  - The first conversation message (the original user task)
 *  - Valid AssistantMessage(toolCalls) / ToolResponseMessage pairs
 */
public final class ContextManager {
    public static final String SYSTEM_PROMPT = """
            You are a helpful assistant with access to tools.
            Use tools whenever they help you give a more accurate answer.
            When you have enough information, respond directly and concisely.
            """.strip();

    public static final int MAX_CONTEXT_MESSAGES = 20;

    public static final int TRIM_ADVISOR_ORDER = ToolCallingAdvisor.DEFAULT_ORDER + 200;

    private ContextManager() {}

    public static CallAdvisor trimAdvisor(int maxMessages) {
        return trimAdvisor(maxMessages, null);
    }

    public static CallAdvisor trimAdvisor(int maxMessages, Runnable onTrim) {
        return new CallAdvisor() {
            @Override
            public String getName() {
                return "HarnessContextTrimAdvisor";
            }

            @Override
            public int getOrder() {
                return TRIM_ADVISOR_ORDER;
            }

            @Override
            public ChatClientResponse adviseCall(ChatClientRequest request, CallAdvisorChain chain) {
                if (maxMessages < 2) {
                    return chain.nextCall(request);
                }

                List<Message> instructions = request.prompt().getInstructions();
                List<Message> systemMessages = new ArrayList<>();
                List<Message> conversation = new ArrayList<>();

                for (Message msg : instructions) {
                    if (msg instanceof SystemMessage) {
                        systemMessages.add(msg);
                    } else {
                        conversation.add(msg);
                    }
                }

                if (conversation.size() <= maxMessages) {
                    return chain.nextCall(request);
                }

                Message first = conversation.get(0);
                int sliceStart = conversation.size() - (maxMessages - 1);

                // Avoid starting the retained window on an orphaned ToolResponseMessage
                while (sliceStart < conversation.size()
                        && conversation.get(sliceStart) instanceof ToolResponseMessage) {
                    sliceStart++;
                }

                List<Message> trimmed = new ArrayList<>(systemMessages.size() + maxMessages);
                trimmed.addAll(systemMessages);
                trimmed.add(first);
                trimmed.addAll(conversation.subList(sliceStart, conversation.size()));

                if (onTrim != null) {
                    onTrim.run();
                }

                Prompt newPrompt = new Prompt(trimmed, request.prompt().getOptions());
                ChatClientRequest mutated = request.mutate().prompt(newPrompt).build();
                return chain.nextCall(mutated);
            }
        };
    }
}
