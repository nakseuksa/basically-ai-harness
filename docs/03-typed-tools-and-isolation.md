# 第 03 课（Pi SDK）：工具工程（上）——强类型契约与白名单隔离

> **对应阶段 Tag**：`pi-sdk/v03`
> **查看本阶增量**：`git diff pi-sdk/v02 pi-sdk/v03 -- tools/`
> **运行本课单测**：`npx tsx --test tests/03-typed-tools-and-isolation.test.ts`

---

## 1. 学习目标

工具（Tools）是智能体与真实世界交互的唯一接口，也是最容易引发幻觉与越权事故的薄弱环节。本课将通过四个递增复杂度的案例，教你如何用 TypeBox + Pi SDK 构造**“在参数层就防呆”**的工具：

1. 用 `noTools: "builtin"` 关闭 Pi SDK 默认文件/Shell 工具，只暴露最小权限白名单 `customTools`；
2. 用 TypeBox `Type.Union([Type.Literal(...)])` 把自由文本约束为强类型枚举；
3. 用嵌套 `Type.Object` + `Type.Array` + `Type.Optional` 表达结构化过滤查询；
4. 用**两步 Schema 自发现模式**防止模型瞎猜数据库列名，并在运行期做白名单校验。

---

## 2. 四种核心工具设计范式

[`tools/showcase.ts`](../tools/showcase.ts) 中实现了 4 组可直接复用的工程样板：

| 工具函数 | 核心设计模式 | 解决的典型故障 |
|---|---|---|
| `createPingTool()` | 零参数健康检查 + `annotations: { readOnlyHint: true }` | 明确只读声明，配合 `noTools: "builtin"` 验证工具白名单隔离 |
| `createWeatherLookupTool()` | TypeBox Union 枚举防呆（`CELSIUS \| FAHRENHEIT`） | 防止模型乱传 `"C"`、`"摄氏度"` 等非约定值；查无城市时返回可选列表提示自纠 |
| `createOrderSearchTool()` | 嵌套 Object + Optional + Array | 替代难以解析的自然语言查询串，把过滤逻辑留在确定性代码中 |
| `createOrderDatabaseTools()` | Schema 自发现（`describe_order_schema` + `query_orders_by_column`） | 避免在 System Prompt 里硬塞几十张表结构，同时在代码层校验 `allowedColumns` 白名单 |

### 为什么优先“在 Schema 层防呆”而不是“写更长的 Prompt”？

Harness Engineering 的第一信条是：**能用类型系统、JSON Schema 和确定性校验消灭的错误，绝不依赖模型“自觉记住”**。

- Pi SDK 的 `defineTool()` 会直接把 TypeBox 定义编译成发送给 LLM 的 JSON Schema，同时在运行时自动反序列化并赋予 `execute(_id, params)` 完整的 TypeScript 静态类型推导；
- 当枚举或必填字段缺失时，底层框架可以在进入业务逻辑前直接拦截并把结构化校验失败信息退回模型，形成自然纠错回路。

---

## 3. 代码结构导读

- [`tools/showcase.ts`](../tools/showcase.ts)：4 组强类型工具定义，统一标明 `executionMode: "sequential"` 与 `annotations: { readOnlyHint: true }`。
- [`tests/03-typed-tools-and-isolation.test.ts`](../tests/03-typed-tools-and-isolation.test.ts)：
  - `3.1`：通过 `getCurrentTools(ctx.messages)` 检查真正发送给模型的工具清单，证明默认内置工具已被完全屏蔽，只剩下 `["ping"]`；
  - `3.2`：模拟 `fauxToolCall("get_weather", { city: "Tokyo", unit: "FAHRENHEIT" })`，验证温度换算与工具结果回流；
  - `3.3`：验证嵌套过滤检索订单，以及先调用 `describe_order_schema` 再调用 `query_orders_by_column` 的两步查询链路。

---

## 4. 动手练习

1. 在 `createOrderDatabaseTools()` 的测试中增加一轮错误调用 `query_orders_by_column({ column: "password", value: "x" })`，观察返回给模型的 `Allowed columns: ...` 纠错提示。
2. 给 `createOrderSearchTool()` 增加一个 `maxAmount` 可选字段，并用 `Type.Number({ minimum: 0 })` 约束它非负。
