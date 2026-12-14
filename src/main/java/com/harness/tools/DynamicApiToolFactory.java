package com.harness.tools;

import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.ai.tool.definition.DefaultToolDefinition;
import org.springframework.ai.tool.definition.ToolDefinition;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;

/**
 * Spring AI 2.0 进阶工具工程（v04）：
 *  1. DynamicApiToolFactory : 编程式运行期构建动态 ToolCallback（自定义 JSON Schema，零注解）
 *  2. ExchangeRateTool      : 配合天气工具演示单轮多工具批量调用
 *  3. CalculatorTool        : 演示工具抛异常通过包装装饰器转为 Error 反馈触发模型自愈
 */
public final class DynamicApiToolFactory {
    private static final ObjectMapper JSON = new ObjectMapper();

    private DynamicApiToolFactory() {}

    public static ToolCallback createDynamicTool(
            String name,
            String description,
            Map<String, String> stringParams,
            List<String> requiredParams,
            Function<Map<String, Object>, String> handler
    ) {
        Map<String, Object> properties = new LinkedHashMap<>();
        stringParams.forEach((k, desc) -> properties.put(k, Map.of("type", "string", "description", desc)));
        Map<String, Object> schema = new LinkedHashMap<>();
        schema.put("type", "object");
        schema.put("properties", properties);
        if (requiredParams != null && !requiredParams.isEmpty()) {
            schema.put("required", requiredParams);
        }

        String inputSchema = JSON.writeValueAsString(schema);
        ToolDefinition definition = DefaultToolDefinition.builder()
                .name(name)
                .description(description)
                .inputSchema(inputSchema)
                .build();

        return new ToolCallback() {
            @Override
            public ToolDefinition getToolDefinition() {
                return definition;
            }

            @Override
            public String call(String toolInput) {
                return call(toolInput, null);
            }

            @Override
            public String call(String toolInput, ToolContext toolContext) {
                String raw = (toolInput == null || toolInput.isBlank()) ? "{}" : toolInput;
                Map<String, Object> parsed = JSON.readValue(raw, new TypeReference<>() {});
                return handler.apply(parsed);
            }
        };
    }

    public static class ExchangeRateTool {
        private static final Map<String, Double> RATES = Map.of(
                "USD->JPY", 150.0,
                "USD->CNY", 7.2,
                "EUR->USD", 1.08
        );

        @Tool(name = "convert_currency", description = "将指定金额从源币种换算为目标币种")
        public String convertCurrency(
                @ToolParam(description = "金额") double amount,
                @ToolParam(description = "源币种代码，例如 USD、EUR") String from,
                @ToolParam(description = "目标币种代码，例如 JPY、CNY、USD") String to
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
        @Tool(name = "divide", description = "计算 a / b，b 必须为非零数字")
        public String divide(
                @ToolParam(description = "被除数 a") double a,
                @ToolParam(description = "除数 b，不能为 0") double b
        ) {
            if (b == 0) {
                throw new IllegalArgumentException("除数不能为 0，请更换非零除数后重试。");
            }
            return String.valueOf(a / b);
        }
    }
}
