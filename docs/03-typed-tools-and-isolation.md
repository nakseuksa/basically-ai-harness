# 第 03 课（Spring AI 2.0）：强类型工具设计与白名单隔离

> **对应阶段 Tag**：`spring-ai/v03`
> **查看本阶增量**：`git diff spring-ai/v02 spring-ai/v03 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson03TypedToolsAndIsolationTest"`

---

## 1. 上一步的痛点

纯文本大模型无法查询实时数据、操作数据库或调用业务接口。如果直接在 Prompt 里让模型拼 JSON 参数再手动解析，很快就会遇到：
- 模型把 `CELSIUS` 拼成 `celsius` / `C` 导致参数解析失败；
- 一旦把整个系统的工具全注册进 `ChatClient`，模型可能误调高危工具（缺少最小权限白名单隔离）。

---

## 2. 本阶核心设计：防呆 Schema + `ToolCallingAdvisor` 隐式循环

```
ChatClient.prompt("帮我查待处理订单")
        │
        ▼
  MessageChatMemoryAdvisor    ← 位于工具循环外层，只持久化干净的 user + final assistant
        │
        ▼
  ToolCallingAdvisor          ← 自动驱动 ReAct 循环，直到模型返回无 toolCalls 的最终回复
        ├── 1. 带上白名单 ToolCallbackProvider 的 JSON Schema 发给模型
        ├── 2. 收到 toolCalls -> 自动反射反序列化 Enum / nested record 参数并执行 @Tool 方法
        └── 3. 将 ToolResponseMessage 回灌本轮临时上下文，再次请求模型
```

### 四大核心工具设计模式（`ToolShowcase`）
1. **白名单隔离**：只有显式传入 `AgentSession.Builder.tools(...)` 的 `ToolCallback` 会暴露给模型，天然防越权。
2. **枚举防呆（Pokayoke）**：`@Tool` + `@ToolParam` 配合 Java `enum` 自动生成 JSON Schema `enum` 约束。
3. **复杂嵌套结构**：支持嵌套 `record` + `enum` + `List<String>` 自动反序列化。
4. **Schema 自发现**：`describe_order_schema` -> `query_orders_by_column`，先探查字段再精确查询。

### 跨栈差异导读（重要：记忆粒度差异！）
- **Spring AI 2.0**：`MessageChatMemoryAdvisor` 默认运行在 `ToolCallingAdvisor` **外层**。单次 `prompt()` 内的多轮工具调用与 `ToolResponseMessage` 由 `ToolCallingAdvisor` 在本轮临时上下文中维护；结束后写回 `ChatMemory` 的只有干净的 `UserMessage` 与最终 `AssistantMessage`（跨 `prompt()` 不会携带上一轮的中间工具噪音）。
- **LangChain4j / Pi SDK**：显式会话历史默认保存完整消息链（包含 `AiMessage(toolCalls)` 与 `ToolExecutionResultMessage`）。

---

## 3. 常见坑

1. **继承类中的 `@Tool` 扫描**：Spring AI 的 `ToolCallbacks.from(obj)` 仅扫描声明类方法，不支持自动扫描父类 `@Tool` 注解；遇到读写工具分层时应采用组合方式（`ToolCallbacks.from(readOnlySet, writeSet)`），而不是继承。
2. **忘记加 `-parameters` 编译参数**：Gradle 必须开启 `options.compilerArgs.add("-parameters")`，否则反射拿不到方法参数名导致 Schema 退化为 `arg0`。

---

## 4. 课后动手扩展题

1. 在 `ToolShowcase` 中新增一个带 `enum` 状态过滤的工单查询工具，并用 `FauxChatModel` 编写单元测试验证 Schema 生成。
2. 对比 `git show lc4j/v03:src/main/java/com/harness/agent/AgentSession.java`，体会 Spring AI 隐式递归循环与 LangChain4j 显式白盒 `while` 循环各自的调试体验差异。

---

**下一课预告（`spring-ai/v04`）**：如果工具不是编译期写死的 Java 方法，而是运行期动态加载的外部 API，且模型单轮并发调用 3 个工具或者传错参数抛异常，该怎么优雅接住？
