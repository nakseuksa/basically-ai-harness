# 第 04 课（Spring AI 2.0）：动态工具、单轮多工具与错误自愈

> **对应阶段 Tag**：`spring-ai/v04`
> **查看本阶增量**：`git diff spring-ai/v03 spring-ai/v04 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson04AdvancedToolPatternsTest"`

---

## 1. 上一步的痛点

在真实业务中，工具不会永远在编译期写死，而且模型调用工具时经常出错：
1. **插件化/低代码工具**：很多时候工具列表来自运行期配置或 MCP 服务器，无法提前写 Java `@Tool` 类。
2. **工具抛异常直接炸掉整个请求**：例如模型把除数传成 `0` 触发 `IllegalArgumentException`，如果直接冒泡，Agent 连自我纠偏的机会都没有。
3. **单轮多工具调用**：现代大模型经常在一次回复里同时发出 3 个 `ToolCall`（如查东京天气 + 查伦敦天气 + 换算汇率），Harness 必须保证全部结果精准按 `id` 打包回传。

---

## 2. 本阶核心架构

```
DynamicApiToolFactory.create(...)
        │   零注解构建 ToolDefinition(name, description, inputSchema) + ToolCallback
        ▼
  wrapSafeTool(ToolCallback)   ← 装饰器模式：捕获底层异常，解包根因转成 "Error: <actionable hint>"
        │
        ▼
  ToolCallingAdvisor           ← 自动在单轮内执行全部 ToolCall，打包进单个 ToolResponseMessage
```

### 跨栈差异导读（Spring AI 2.0 vs LangChain4j vs Pi SDK）
- **单轮多工具返回格式**：Spring AI 2.0 将同一轮所有并行工具的结果打包在**单个 `ToolResponseMessage`** 内；而 LangChain4j 与 Pi SDK 为每个工具调用生成一条独立的结果消息。这一差异将在第 07 课上下文裁剪时直接影响窗口边界对齐策略！
- **动态工具声明**：Spring AI 直接实现 `ToolCallback` + `DefaultToolDefinition`；LangChain4j 使用 `ToolSpecification` + `ToolExecutor`；Pi SDK 使用 `defineTool` + TypeBox。

---

## 3. 常见坑

1. **只返回泛泛的 `"Error: Internal error"`**：错误提示越具体（例如“除数不能为 0，请更换非零除数后重试”），模型在下一轮自动修正参数的成功率越高。
2. **Spring AI 2.0 JSON 字符串双引号包裹**：部分 `ToolCallback` 返回值会被序列化为带双引号的 JSON 字符串，后续第 06 课的 `ToolInterceptor` 会统一做 `unwrapJsonString`。

---

## 4. 课后动手扩展题

1. 用 `DynamicApiToolFactory` 编写一个模拟 HTTP GET 的动态工具，当 URL 不以 `https://` 开头时抛出可读的纠偏提示，用 `FauxChatModel` 测试模型自动补齐协议重试。
2. 对比 `git show pi-sdk/v04:tools/dynamic-factory.ts`，观察 Pi SDK 如何用 `executionMode: "parallel"` 声明只读并发工具。

---

**下一课预告（`spring-ai/v05`）**：Spring AI 的 `ToolCallingAdvisor` 自动驱动了多轮工具循环，但也像一个“黑盒”——我们怎么在不拆掉 `ChatClient` 的前提下，实时观测每一轮发了多少消息、调了什么工具、耗了多少步？
