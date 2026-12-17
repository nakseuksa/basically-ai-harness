import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  attachToolCapabilities,
  type KernelToolDefinition,
} from "../../drivers/index.js";

export function createPingTool(): KernelToolDefinition {
  return attachToolCapabilities(
    defineTool({
      name: "ping",
      label: "Ping",
      description: "检查服务是否存活，返回 pong",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => ({
        content: [{ type: "text", text: "pong" }],
        details: {},
      }),
    }),
    []
  );
}

export function createWeatherLookupTool(): KernelToolDefinition {
  const celsiusByCity: Record<string, number> = {
    Tokyo: 22.0,
    London: 13.0,
    Beijing: 18.5,
  };

  return attachToolCapabilities(
    defineTool({
      name: "get_weather",
      label: "Get Weather",
      description:
        "查询指定城市的实时气温，必须显式选择温度单位（CELSIUS 或 FAHRENHEIT）。",
      parameters: Type.Object({
        city: Type.String({
          description: "城市英文名，例如 Tokyo、London、Beijing",
        }),
        unit: Type.Union([Type.Literal("CELSIUS"), Type.Literal("FAHRENHEIT")], {
          description: "温度单位枚举：CELSIUS 或 FAHRENHEIT",
        }),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, params) => {
        const c = celsiusByCity[params.city];
        if (c === undefined) {
          return {
            content: [
              {
                type: "text",
                text: `未找到城市 "${params.city}"。可选城市: ${Object.keys(celsiusByCity).join(", ")}`,
              },
            ],
            details: { city: params.city, unit: params.unit },
          };
        }
        const text =
          params.unit === "FAHRENHEIT"
            ? `${params.city}: ${((c * 9) / 5 + 32).toFixed(1)}°F`
            : `${params.city}: ${c.toFixed(1)}°C`;
        return {
          content: [{ type: "text", text }],
          details: { city: params.city, unit: params.unit },
        };
      },
    }),
    ["net:read"]
  );
}

export function createOrderSearchTool(): KernelToolDefinition {
  const orders = [
    {
      orderId: "ORD-1001",
      tier: "VIP",
      tags: ["urgent", "overseas"],
      amount: 1280,
      status: "PAID",
    },
    {
      orderId: "ORD-1002",
      tier: "STANDARD",
      tags: ["domestic"],
      amount: 99,
      status: "SHIPPED",
    },
    {
      orderId: "ORD-1003",
      tier: "VIP",
      tags: ["urgent", "domestic"],
      amount: 450,
      status: "PAID",
    },
    {
      orderId: "ORD-1004",
      tier: "ENTERPRISE",
      tags: ["overseas", "sla"],
      amount: 8900,
      status: "PENDING",
    },
  ];

  return attachToolCapabilities(
    defineTool({
      name: "search_orders",
      label: "Search Orders",
      description: "按嵌套过滤条件（客户等级、必需标签列表、最低金额）检索订单列表",
      parameters: Type.Object({
        filter: Type.Object({
          tier: Type.Optional(
            Type.Union([
              Type.Literal("STANDARD"),
              Type.Literal("VIP"),
              Type.Literal("ENTERPRISE"),
            ])
          ),
          requiredTags: Type.Optional(Type.Array(Type.String())),
          minAmount: Type.Optional(Type.Number()),
        }),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, { filter }) => {
        const matched = orders.filter((o) => {
          if (filter.tier && o.tier !== filter.tier) return false;
          if (
            filter.requiredTags &&
            !filter.requiredTags.every((t) => o.tags.includes(t))
          ) {
            return false;
          }
          if (filter.minAmount !== undefined && o.amount < filter.minAmount) {
            return false;
          }
          return true;
        });
        const text =
          matched.length === 0
            ? "[] (无匹配订单)"
            : matched
                .map(
                  (o) =>
                    `${o.orderId} | tier=${o.tier} | amount=$${o.amount} | status=${o.status}`
                )
                .join("\n");
        return { content: [{ type: "text", text }], details: { count: matched.length } };
      },
    }),
    ["db:read"]
  );
}

export function createOrderDatabaseTools(): KernelToolDefinition[] {
  const allowedColumns = ["order_id", "tier", "status"] as const;
  const rows: Record<string, string>[] = [
    { order_id: "ORD-1001", tier: "VIP", status: "PAID" },
    { order_id: "ORD-1002", tier: "STANDARD", status: "SHIPPED" },
    { order_id: "ORD-1004", tier: "ENTERPRISE", status: "PENDING" },
  ];

  const describeSchema = attachToolCapabilities(
    defineTool({
      name: "describe_order_schema",
      label: "Describe Order Schema",
      description: "查看订单表的可查询字段列表与示例取值",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => ({
        content: [
          {
            type: "text",
            text: "Table orders columns: order_id (e.g. ORD-1001), tier (STANDARD|VIP|ENTERPRISE), status (PAID|SHIPPED|PENDING)",
          },
        ],
        details: {},
      }),
    }),
    ["db:read"]
  );

  const queryByColumn = attachToolCapabilities(
    defineTool({
      name: "query_orders_by_column",
      label: "Query Orders By Column",
      description: "按指定列名和精确值查询订单表；仅允许查询白名单字段",
      parameters: Type.Object({
        column: Type.String({
          description: "列名，须先通过 describe_order_schema 确认",
        }),
        value: Type.String({ description: "精确匹配值" }),
      }),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, { column, value }) => {
        if (!(allowedColumns as readonly string[]).includes(column)) {
          return {
            content: [
              {
                type: "text",
                text: `Invalid column "${column}". Allowed columns: ${allowedColumns.join(", ")}`,
              },
            ],
            details: { count: 0 },
          };
        }
        const hits = rows.filter(
          (r) => r[column]?.toLowerCase() === value.toLowerCase()
        );
        return {
          content: [
            {
              type: "text",
              text: hits.length ? JSON.stringify(hits) : "No matching rows.",
            },
          ],
          details: { count: hits.length },
        };
      },
    }),
    ["db:read"]
  );

  return [describeSchema, queryByColumn];
}
