# 第 04 课：工具工程（下）—— 动态 Schema、单轮多工具与错误自愈

> **对应阶段 Tag**：`lc4j/v04`
> **查看本阶增量**：`git diff lc4j/v03 lc4j/v04 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson04AdvancedToolPatternsTest"`

---

## 1. 上一步的痛点

用完 `lc4j/v03` 后，真实项目里立刻会遇到 3 个棘手情况：
1. **工具不是写死在 Java 类里的**：比如你要对接 MCP Server、内部 OpenAPI 平台或动态插件，编译期根本没有 `@Tool` 方法。
2. **模型一轮同时发起多个工具调用**：比如“查东京天气 + 查伦敦天气 + 算汇率”，一次 `AiMessage` 里会包含 3 个 `ToolExecutionRequest`。如果漏回任意一条或 `toolCallId` 错位，主流大模型接口会直接报 HTTP 400。
3. **工具内部抛出异常直接把进程炸崩**：在 `lc4j/v03` 里，只要工具方法 `throw new IllegalArgumentException(...)`，整个 `prompt()` 就直接崩溃退出，模型完全没有机会看到错误信息并修正参数。

---

## 2. 本阶核心机制

### 2.1 编程式动态工具（`DynamicApiToolFactory`）
跳过反射注解，直接用 `ToolSpecification.builder()` + `JsonObjectSchema.builder()` 组装 Schema，再配合 Lambda 执行器：
- 这正是所有 MCP 客户端与动态插件系统的底层原理。

### 2.2 错误即反馈（Error-as-Observation）
对比 `v03` 与 `v04` 的 `AgentSession.java` Diff：
- **解包根因**：反射调用工具抛出的异常通常被包装在 `InvocationTargetException` 里，`unwrap(err)` 会剥离外壳，把真正的业务报错信息返回给模型。
- **可行动提示（Actionable Error）**：遇到未知工具名时，不再只回复冷冰冰的 `"Unknown tool"`，而是附带 `Available tools: [...]`，让模型下一轮秒级纠偏！

---

## 3. 初学者常见踩坑

1. **把异常堆栈原样吐给大模型**：几百行 Java StackTrace 既浪费 Token 又干扰模型判断；只返回简明根因 + 下一步建议即可。
2. **忽略 `ToolExecutionRequest.id()`**：构造结果必须使用 `ToolExecutionResultMessage.from(request, resultText)`，这样框架会自动绑定对应的 `id` 与 `toolName`。

---

## 4. 课后动手扩展题

1. 在 `DynamicApiToolFactory` 中增加对整型（`addIntegerProperty`）和布尔型（`addBooleanProperty`）动态参数的支持。
2. 在 `Lesson04AdvancedToolPatternsTest` 中写一个测试用例：向 `convert_currency` 传入不支持的币种 `"BTC->USD"`，观察错误信息里的支持列表如何引导模型自动改查 `"USD->JPY"`。

---

**下一课预告（`lc4j/v05`）**：工具循环跑起来之后，现在就像一个“黑盒”——终端静悄悄的，一旦模型多跑了几轮，我们完全不知道它每一步发了什么、调了谁、耗时多久。第 05 课引入 Java 21 密封事件流 `AgentEvent` 与结构化 `Trace`！
