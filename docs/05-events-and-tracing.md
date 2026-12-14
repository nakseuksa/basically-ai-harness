# 第 05 课：可观测性 —— 密封事件流 `AgentEvent` 与结构化 `Trace`

> **对应阶段 Tag**：`lc4j/v05`
> **查看本阶增量**：`git diff lc4j/v04 lc4j/v05 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson05EventsAndTracingTest"`

---

## 1. 上一步的痛点

在 `lc4j/v04` 中，工具循环虽然已经能报错自愈，但它是一个**黑盒**：调用方只能拿到最后的 `getLastAssistantText()`，既看不到中间调用了几次模型、每次传了多少条消息，也无法事后审计模型到底有没有真的调用工具（这在第 10 课的语义校验 `Verify` 中至关重要）。

---

## 2. 本阶架构演进

我们引入两条核心工程实践：
1. **Java 21 `sealed interface AgentEvent`**：把智能体生命周期的 8 个关键节点（`AgentStart` → `TurnStart` → `AssistantResponse` → `ToolExecutionStart` → `ToolExecutionEnd` → `TurnEnd` → `AgentEnd` → `AgentSettled`）建模为密封类型。订阅方用 `switch (event)` 时由编译器强制穷尽检查。
2. **`AgentLoop` 订阅归档器**：`AgentLoop` 不侵入 `AgentSession` 的核心循环，而是像普通观察者一样调用 `session.subscribe(...)`，把流式事件组装成结构化的 `LoopResult.trace()`。

---

## 3. 课后动手扩展题

1. 在 `Lesson05EventsAndTracingTest` 中新增一个自定义订阅器，统计本次执行中“工具报错次数”和“总工具调用次数”。
2. 为 `ToolExecutionEnd` 增加 `long durationMs` 字段，记录每次工具执行的真实耗时。

---

**下一课预告（`lc4j/v06`）**：事件流只能“只读旁观”，无法“出手拦截”。如果要禁止模型执行 `DROP TABLE`，或者在工具返回密钥进入大模型上下文之前先自动打码脱敏，该怎么设计才不会把 `AgentSession` 改得一团糟？第 06 课揭晓微内核扩展切面 `HarnessExtension`！
