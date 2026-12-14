# 第 04 课（Pi SDK）：工具工程（下）——动态工具、批量并发与错误自愈

> **对应阶段 Tag**：`pi-sdk/v04`
> **查看本阶增量**：`git diff pi-sdk/v03 pi-sdk/v04 -- tools/`
> **运行本课单测**：`npx tsx --test tests/04-advanced-tool-patterns.test.ts`

---

## 1. 学习目标

静态 `defineTool()` 能解决 80% 的工具需求，但在真实系统中你很快会遇到三个进阶挑战：工具清单来自运行期配置（如 OpenAPI / MCP）、模型单轮发起多次调用、以及工具运行期抛出异常。本课你将掌握：

1. 用 `createDynamicApiTool()` 在运行期基于元数据动态组装 TypeBox Schema；
2. 理解 Pi SDK 的 `executionMode: "parallel"` vs `"sequential"` 与单轮多工具批量回传机制；
3. 利用工具抛错自动转为 `isError: true` 的 `toolResult` 消息，让模型在下一轮完成错误自愈。

---

## 2. 三大进阶工具模式详解

### 模式一：运行期动态 Schema 工厂（`createDynamicApiTool`）

在对接外部 REST API、插件市场或 MCP Server 时，工具名称与参数往往要在启动时甚至请求时才确定。[`tools/dynamic-factory.ts`](../tools/dynamic-factory.ts) 展示了如何在运行期拼装 `Record<string, TSchema>` 再交给 `Type.Object(props)`，动态生成完全合法的强类型工具。

### 模式二：单轮多工具批量调用与并发模式声明

现代模型支持在单次 Assistant 回复中同时返回多个 `toolCall`（如一次查东京天气、伦敦天气和汇率）。Pi SDK 支持在工具定义中精细声明并发策略：

- `executionMode: "parallel"` + `annotations: { readOnlyHint: true }`（如 `createExchangeRateTool()`）：显式向运行时声明该工具无共享写入副作用，可与其他可并行只读工具并发执行以降低端到端延迟；
- `executionMode: "sequential"`（如浏览器点击、文件写入或依赖前序状态的工具）：强制串行执行，避免竞态条件。

> **工程准则**：只有纯只读、无共享可变状态（或内部线程/协程安全）的工具才能声明 `executionMode: "parallel"`；任何有副作用或操作单一外部会话（如单一 Playwright Page）的工具必须保持 `"sequential"`。

### 模式三：结构化错误反馈与模型自愈

在 `createCalculatorTool()` 中，当除数为 `0` 时直接抛出包含明确指导意义的错误：

```ts
if (b === 0) {
  throw new Error("除数不能为 0，请更换非零除数后重试。");
}
```

Pi SDK 不会让整个会话崩溃，而是把异常捕获并包装成 `role: "toolResult", isError: true` 的消息回传给模型。模型看到明确的错误原因后，会在下一轮自动修正参数并重试。

---

## 3. 代码结构导读

- [`tools/dynamic-factory.ts`](../tools/dynamic-factory.ts)：实现 `createDynamicApiTool`、`createExchangeRateTool` 与 `createCalculatorTool`。
- [`tests/04-advanced-tool-patterns.test.ts`](../tests/04-advanced-tool-patterns.test.ts)：
  - `4.1`：动态构造 `fetch_issue` 工具并完成调用；
  - `4.2`：模拟单轮发出 3 个 `fauxToolCall`，验证全部 3 条 `toolResult` 精确对齐回传；
  - `4.3`：模拟 `divide(10, 0)` 触发 `isError: true`，随后模型自动修正为 `divide(10, 2)` 得到正确结果 `5`。

---

## 4. 动手练习

1. 给 `createDynamicApiTool()` 增加一个 `optionalParams?: Record<string, string>` 选项，使用 `Type.Optional(Type.String(...))` 支持可选参数。
2. 思考：如果模型在 `4.3` 中连续 3 次都传 `b: 0` 陷入死循环怎么办？我们将在第 08 课用 `maxConsecutiveToolErrors` 护栏彻底兜底。
