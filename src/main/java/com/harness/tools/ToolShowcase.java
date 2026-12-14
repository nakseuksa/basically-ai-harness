package com.harness.tools;

import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * 工具工程教学案例集（v03）：展示初级程序员最常用的 4 类强类型工具设计范式。
 *
 *  1. PingTool          : 零参数最小工具
 *  2. WeatherLookupTool : 枚举防呆设计（Pokayoke）—— 用 Java Enum 锁死合法取值，杜绝模型乱传单位字符串
 *  3. OrderSearchTool   : 复杂嵌套对象（record + enum + List<String>）自动推导嵌套 JSON Schema
 *  4. OrderDatabaseTool : Schema 自发现模式（describe_schema + query_orders），让模型先查表结构再查数据
 */
public final class ToolShowcase {
    private ToolShowcase() {}

    // ── 范式 1：零参数最小工具 ───────────────────────────────────────────

    public static class PingTool {
        @Tool(name = "ping", value = "检查服务是否存活，返回 pong")
        public String ping() {
            return "pong";
        }
    }

    // ── 范式 2：枚举防呆（Pokayoke）工具 ─────────────────────────────────

    public enum TemperatureUnit {
        CELSIUS,
        FAHRENHEIT
    }

    public static class WeatherLookupTool {
        private final Map<String, Double> celsiusByCity = Map.of(
                "Tokyo", 22.0,
                "London", 13.0,
                "Beijing", 18.5
        );

        @Tool(name = "get_weather", value = "查询指定城市的实时气温。必须显式选择温度单位（CELSIUS 或 FAHRENHEIT）。")
        public String getWeather(
                @P("城市英文名，例如 Tokyo、London、Beijing") String city,
                @P("温度单位枚举：CELSIUS（摄氏度）或 FAHRENHEIT（华氏度）") TemperatureUnit unit
        ) {
            Double c = celsiusByCity.get(city);
            if (c == null) {
                return "未找到城市 \"" + city + "\"。可选城市: " + String.join(", ", celsiusByCity.keySet());
            }
            if (unit == TemperatureUnit.FAHRENHEIT) {
                double f = c * 9.0 / 5.0 + 32.0;
                return String.format(Locale.ROOT, "%s: %.1f°F", city, f);
            }
            return String.format(Locale.ROOT, "%s: %.1f°C", city, c);
        }
    }

    // ── 范式 3：复杂嵌套 record + enum + List 参数工具 ────────────────────

    public enum CustomerTier {
        STANDARD,
        VIP,
        ENTERPRISE
    }

    public record OrderFilter(
            @P("客户等级枚举：STANDARD、VIP 或 ENTERPRISE") CustomerTier tier,
            @P("必须同时包含的订单标签列表，例如 [\"urgent\", \"overseas\"]") List<String> requiredTags,
            @P("最低订单金额（美元），可为 null 表示不限") Double minAmount
    ) {}

    public record OrderRecord(
            String orderId,
            CustomerTier tier,
            List<String> tags,
            double amount,
            String status
    ) {}

    public static class OrderSearchTool {
        private final List<OrderRecord> orders = List.of(
                new OrderRecord("ORD-1001", CustomerTier.VIP, List.of("urgent", "overseas"), 1280.0, "PAID"),
                new OrderRecord("ORD-1002", CustomerTier.STANDARD, List.of("domestic"), 99.0, "SHIPPED"),
                new OrderRecord("ORD-1003", CustomerTier.VIP, List.of("urgent", "domestic"), 450.0, "PAID"),
                new OrderRecord("ORD-1004", CustomerTier.ENTERPRISE, List.of("overseas", "sla"), 8900.0, "PENDING")
        );

        @Tool(name = "search_orders", value = "按嵌套过滤条件（客户等级、必需标签列表、最低金额）检索订单列表")
        public String searchOrders(@P("结构化订单筛选条件") OrderFilter filter) {
            List<OrderRecord> matched = orders.stream()
                    .filter(o -> filter.tier() == null || o.tier() == filter.tier())
                    .filter(o -> filter.requiredTags() == null || o.tags().containsAll(filter.requiredTags()))
                    .filter(o -> filter.minAmount() == null || o.amount() >= filter.minAmount())
                    .toList();

            if (matched.isEmpty()) {
                return "[] (无匹配订单)";
            }
            return matched.stream()
                    .map(o -> String.format(Locale.ROOT,
                            "%s | tier=%s | amount=$%.0f | status=%s | tags=%s",
                            o.orderId(), o.tier(), o.amount(), o.status(), o.tags()))
                    .collect(Collectors.joining("\n"));
        }
    }

    // ── 范式 4：Schema 自发现（先查结构，再查数据）数据库工具 ──────────────

    public static class OrderDatabaseTool {
        private static final List<String> ALLOWED_COLUMNS = List.of("order_id", "tier", "status");
        private final List<Map<String, String>> rows = List.of(
                Map.of("order_id", "ORD-1001", "tier", "VIP", "status", "PAID"),
                Map.of("order_id", "ORD-1002", "tier", "STANDARD", "status", "SHIPPED"),
                Map.of("order_id", "ORD-1004", "tier", "ENTERPRISE", "status", "PENDING")
        );

        @Tool(name = "describe_order_schema", value = "查看订单表的可查询字段列表与示例取值，在不确定列名时应先调用本工具")
        public String describeOrderSchema() {
            return "Table orders columns: order_id (e.g. ORD-1001), tier (STANDARD|VIP|ENTERPRISE), status (PAID|SHIPPED|PENDING)";
        }

        @Tool(name = "query_orders_by_column", value = "按指定列名和精确值查询订单表；仅允许查询白名单字段")
        public String queryOrdersByColumn(
                @P("列名，必须先通过 describe_order_schema 确认") String column,
                @P("精确匹配值") String value
        ) {
            if (!ALLOWED_COLUMNS.contains(column)) {
                return "Invalid column \"" + column + "\". Allowed columns are: "
                        + String.join(", ", ALLOWED_COLUMNS)
                        + ". Call describe_order_schema for valid values.";
            }
            List<Map<String, String>> hits = rows.stream()
                    .filter(r -> value.equalsIgnoreCase(r.get(column)))
                    .toList();
            return hits.isEmpty() ? "No matching rows." : hits.toString();
        }
    }
}
