package com.harness.agent;

import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.agent.tool.ToolSpecifications;
import dev.langchain4j.service.tool.DefaultToolExecutor;
import dev.langchain4j.service.tool.ToolExecutor;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * LangChain4j 工具定义对（Schema 描述 + 可执行回调）。
 *
 * 支持两种构建方式：
 *  1. 声明式 `@Tool` + `@P` 注解（`fromAnnotated`）—— 适合编译期确定的强类型 Java 工具
 *  2. 编程式 `ToolSpecification.builder()` + Lambda（`of`）—— 适合运行期动态注册的插件/API 工具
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
     * 扫描 Java 对象（含继承链）中所有带 `@Tool` 注解的方法，按工具名去重（子类覆写优先）并按名称排序生成确定性列表。
     */
    public static List<ToolDefinition> fromAnnotated(Object toolInstance) {
        Map<String, ToolDefinition> byName = new LinkedHashMap<>();
        for (Class<?> cls = toolInstance.getClass(); cls != null && cls != Object.class; cls = cls.getSuperclass()) {
            List<Method> declared = new ArrayList<>();
            for (Method method : cls.getDeclaredMethods()) {
                if (method.isAnnotationPresent(Tool.class)) {
                    declared.add(method);
                }
            }
            declared.sort(Comparator.comparing(Method::getName));
            for (Method method : declared) {
                ToolSpecification spec = ToolSpecifications.toolSpecificationFrom(method);
                // 子类先扫描；父类中同名 @Tool 方法不再重复注册
                byName.putIfAbsent(spec.name(), new ToolDefinition(spec, new DefaultToolExecutor(toolInstance, method)));
            }
        }

        List<ToolDefinition> defs = new ArrayList<>(byName.values());
        defs.sort(Comparator.comparing(ToolDefinition::name));
        return List.copyOf(defs);
    }
}
