package com.harness.agent;

import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.agent.tool.ToolSpecifications;
import dev.langchain4j.service.tool.DefaultToolExecutor;
import dev.langchain4j.service.tool.ToolExecutor;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Pairs a LangChain4j ToolSpecification (JSON Schema sent to the LLM) with
 * its ToolExecutor (Java code invoked when the model calls the tool).
 *
 * Supports both:
 *  - Declarative `@Tool` + `@P` annotated Java objects (`fromAnnotated`)
 *  - Programmatic `ToolSpecification.builder()` + lambda (`of`)
 */
public record ToolDefinition(
        ToolSpecification specification,
        ToolExecutor executor
) {
    public String name() {
        return specification.name();
    }

    public static ToolDefinition of(ToolSpecification specification, ToolExecutor executor) {
        return new ToolDefinition(specification, executor);
    }

    /**
     * Extracts all `@Tool`-annotated methods from a Java object into executable ToolDefinitions.
     */
    public static List<ToolDefinition> fromAnnotated(Object toolInstance) {
        List<Method> methods = new ArrayList<>();
        for (Method method : toolInstance.getClass().getDeclaredMethods()) {
            if (method.isAnnotationPresent(Tool.class)) {
                methods.add(method);
            }
        }
        methods.sort(Comparator.comparing(Method::getName));

        List<ToolDefinition> defs = new ArrayList<>(methods.size());
        for (Method method : methods) {
            ToolSpecification spec = ToolSpecifications.toolSpecificationFrom(method);
            ToolExecutor executor = new DefaultToolExecutor(toolInstance, method);
            defs.add(new ToolDefinition(spec, executor));
        }
        return List.copyOf(defs);
    }
}
