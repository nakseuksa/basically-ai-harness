import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";

/**
 * Pi SDK 进阶工具工程（v04）：
 *  1. createDynamicApiTool : 运行期根据元数据动态组装 TypeBox Schema 与回调（无需手写静态定义）
 *  2. createExchangeRateTool : 配合天气工具演示单轮多工具批量调用
 *  3. createCalculatorTool   : 抛异常时 Pi 自动将其转为 isError=true 的 toolResult 反馈给模型自愈
 */
export function createDynamicApiTool(options: {
  name: string;
  description: string;
  stringParams: Record<string, string>;
  handler: (args: Record<string, string>) => Promise<string> | string;
}) {
  const props: Record<string, TSchema> = {};
  for (const [k, desc] of Object.entries(options.stringParams)) {
    props[k] = Type.String({ description: desc });
  }

  return defineTool({
    name: options.name,
    label: options.name,
    description: options.description,
    parameters: Type.Object(props),
    executionMode: "sequential",
    execute: async (_id, params) => {
      const text = await options.handler(params as Record<string, string>);
      return { content: [{ type: "text", text }], details: {} };
    },
  });
}

export function createExchangeRateTool() {
  const rates: Record<string, number> = {
    "USD->JPY": 150.0,
    "USD->CNY": 7.2,
    "EUR->USD": 1.08,
  };

  return defineTool({
    name: "convert_currency",
    label: "Convert Currency",
    description: "将指定金额从源币种换算为目标币种",
    parameters: Type.Object({
      amount: Type.Number({ description: "金额" }),
      from: Type.String({ description: "源币种，如 USD" }),
      to: Type.String({ description: "目标币种，如 JPY" }),
    }),
    executionMode: "parallel",
    annotations: { readOnlyHint: true },
    execute: async (_id, { amount, from, to }) => {
      const key = `${from.toUpperCase()}->${to.toUpperCase()}`;
      const rate = rates[key];
      if (!rate) {
        throw new Error(`不支持的汇率对 ${key}，支持列表: ${Object.keys(rates).join(", ")}`);
      }
      const text = `${amount.toFixed(2)} ${from} = ${(amount * rate).toFixed(2)} ${to}`;
      return { content: [{ type: "text", text }], details: { key, rate } };
    },
  });
}

export function createCalculatorTool() {
  return defineTool({
    name: "divide",
    label: "Divide",
    description: "计算 a / b，b 必须为非零数字",
    parameters: Type.Object({
      a: Type.Number({ description: "被除数" }),
      b: Type.Number({ description: "除数，不能为 0" }),
    }),
    executionMode: "sequential",
    execute: async (_id, { a, b }) => {
      if (b === 0) {
        throw new Error("除数不能为 0，请更换非零除数后重试。");
      }
      return { content: [{ type: "text", text: String(a / b) }], details: {} };
    },
  });
}
