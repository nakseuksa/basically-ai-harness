package com.harness.tools;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.harness.agent.ToolDefinition;
import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;
import dev.langchain4j.agent.tool.ToolSpecification;
import dev.langchain4j.model.chat.request.json.JsonObjectSchema;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;

/**
 * 进阶工具工程案例（v04）：
 *  1. DynamicApiToolFactory : 编程式运行期构建 JSON Schema 工具（无需 @Tool 注解，适合 MCP/插件/OpenAPI 网关）
 *  2. ExchangeRateTool      : 配合天气工具演示“单轮多工具并行/批量调用”
 *  3. CalculatorTool        : 演示工具抛异常后如何通过 Harness 转为模型可理解的错误反馈并触发自愈
 */
public final class DynamicApiToolFactory {
    private static final ObjectMapper JSON = new ObjectMapper();

    private DynamicApiToolFactory() {}

    /**
     * 在运行期根据元数据动态构造 ToolDefinition（不依赖编译期 Java 注解）。
     */
    public static ToolDefinition createDynamicTool(
            String name,
            String description,
            Map<String, String> stringParams,
            List<String> requiredParams,
            Function<Map<String, Object>, String> handler
    ) {
        JsonObjectSchema.Builder schemaBuilder = JsonObjectSchema.builder();
        stringParams.forEach(schemaBuilder::addStringProperty);
        if (requiredParams != null && !requiredParams.isEmpty()) {
            schemaBuilder.required(requiredParams);
        }

        ToolSpecification spec = ToolSpecification.builder()
                .name(name)
                .description(description)
                .parameters(schemaBuilder.build())
                .build();

        return ToolDefinition.of(spec, (request, memoryId) -> {
            try {
                String rawArgs = (request.arguments() == null || request.arguments().isBlank())
                        ? "{}"
                        : request.arguments();
                Map<String, Object> parsed = JSON.readValue(rawArgs, new TypeReference<>() {});
                return handler.apply(parsed);
            } catch (Exception e) {
                throw new IllegalArgumentException("Invalid JSON arguments for tool " + name + ": " + e.getMessage(), e);
            }
        });
    }

    public static class ExchangeRateTool {
        private static final Map<String, Double> RATES = Map.of(
                "USD->JPY", 150.0,
                "USD->CNY", 7.2,
                "EUR->USD", 1.08
        );

        @Tool(name = "convert_currency", value = "将指定金额从源币种换算为目标币种")
        public String convertCurrency(
                @P("金额") double amount,
                @P("源币种代码，例如 USD、EUR") String from,
                @P("目标币种代码，例如 JPY、CNY、USD") String to
        ) {
            String key = from.toUpperCase(Locale.ROOT) + "->" + to.toUpperCase(Locale.ROOT);
            Double rate = RATES.get(key);
            if (rate == null) {
                throw new IllegalArgumentException("不支持的汇率对 " + key + "，支持列表: " + RATES.keySet());
            }
            return String.format(Locale.ROOT, "%.2f %s = %.2f %s", amount, from, amount * rate, to);
        }
    }

    public static class CalculatorTool {
        @Tool(name = "divide", value = "计算 a / b，b 必须为非零数字")
        public String divide(@P("被除数 a") double a, @P("除数 b，不能为 0") double b) {
            if (b == 0) {
                throw new IllegalArgumentException("除数不能为 0，请更换非零除数后重试。");
            }
            return String.valueOf(a / b);
        }
    }
}
