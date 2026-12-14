package com.harness.agent;

import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.definition.ToolDefinition;
import org.springframework.ai.tool.metadata.ToolMetadata;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.function.Consumer;

/**
 * Tool-level interceptor interface for Spring AI ToolCallbacks.
 * Mirrors Pi's `tool_call` (permission gate) and `tool_result` (redaction / side-effect recovery)
 * hooks by decorating each Spring AI `ToolCallback`.
 */
public interface ToolInterceptor {
    ObjectMapper JSON = new ObjectMapper();

    sealed interface Decision permits Decision.Allow, Decision.Block {
        record Allow() implements Decision {}

        record Block(String reason) implements Decision {}

        static Decision allow() {
            return new Allow();
        }

        static Decision block(String reason) {
            return new Block(reason);
        }
    }

    default Decision beforeToolCall(String toolName, String arguments) {
        return Decision.allow();
    }

    default String afterToolResult(String toolName, String arguments, String result) {
        return result;
    }

    /**
     * Wraps a Spring AI ToolCallback with interceptors, exception-to-error-text recovery
     * (so the model can retry instead of crashing the JVM), and AgentEvent emission.
     */
    static ToolCallback wrap(
            ToolCallback delegate,
            List<ToolInterceptor> interceptors,
            Consumer<AgentEvent> eventSink
    ) {
        return new ToolCallback() {
            @Override
            public ToolDefinition getToolDefinition() {
                return delegate.getToolDefinition();
            }

            @Override
            public ToolMetadata getToolMetadata() {
                return delegate.getToolMetadata();
            }

            @Override
            public String call(String toolInput) {
                return call(toolInput, null);
            }

            @Override
            public String call(String toolInput, ToolContext toolContext) {
                String name = delegate.getToolDefinition().name();
                String args = toolInput != null ? toolInput : "{}";

                eventSink.accept(new AgentEvent.ToolExecutionStart(name, args));

                Decision decision = Decision.allow();
                for (ToolInterceptor interceptor : interceptors) {
                    decision = interceptor.beforeToolCall(name, args);
                    if (decision instanceof Decision.Block) {
                        break;
                    }
                }

                String result;
                boolean isError = false;

                if (decision instanceof Decision.Block block) {
                    result = "Blocked: " + block.reason();
                    isError = true;
                } else {
                    try {
                        String raw = toolContext != null
                                ? delegate.call(args, toolContext)
                                : delegate.call(args);
                        result = unwrapJsonString(raw);
                    } catch (Exception err) {
                        Throwable root = unwrap(err);
                        result = "Error: " + (root.getMessage() != null ? root.getMessage() : root.toString());
                        isError = true;
                    }
                }

                for (ToolInterceptor interceptor : interceptors) {
                    String updated = interceptor.afterToolResult(name, args, result);
                    if (updated != null) {
                        result = updated;
                    }
                }

                eventSink.accept(new AgentEvent.ToolExecutionEnd(name, args, result, isError));
                return result;
            }
        };
    }

    private static String unwrapJsonString(String raw) {
        if (raw == null) return "";
        if (raw.length() >= 2 && raw.startsWith("\"") && raw.endsWith("\"")) {
            try {
                return JSON.readValue(raw, String.class);
            } catch (Exception ignored) {
                // fall through and return raw string
            }
        }
        return raw;
    }

    private static Throwable unwrap(Throwable t) {
        Throwable cur = t;
        while (cur.getCause() != null && cur.getCause() != cur) {
            cur = cur.getCause();
        }
        return cur;
    }
}
