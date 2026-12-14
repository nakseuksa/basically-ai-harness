# 第 06 课：微内核扩展切面 `HarnessExtension`（权限门禁与密钥脱敏）

> **对应阶段 Tag**：`lc4j/v06`
> **查看本阶增量**：`git diff lc4j/v05 lc4j/v06 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson06ExtensionsLifecycleTest"`

---

## 1. 上一步的痛点

在真实的 Harness 工程中，你很快会收到五花八门的横切需求：
- “只读环境绝对不能执行 `DROP`/`DELETE`/`UPDATE`！”
- “工具输出里的 `sk-xxx` API Key 或用户手机号绝对不能发给第三方大模型！”
- “上下文太长要裁剪、达到步数上限要熔断、触发登录重定向要自动填表！”

如果把这些逻辑全 `if/else` 硬编码塞进 `AgentSession.prompt()`，内核很快就会腐烂成上千行面条代码。

---

## 2. 本阶架构演进：小内核 + 4 大扩展切面

`AgentSession` 保持微内核，对外暴露 4 个确定性切面钩子（`HarnessExtension`）：

```
   [onContext]  ──►  调用 LLM  ──►  [beforeToolCall]  ──►  执行工具  ──►  [afterToolResult]  ──►  [onTurnEnd]
  裁剪/摘要/熔断                      权限门禁(Allow/Block)                脱敏/截断/登录恢复       早停/审计
```

> **核心安全原则**：永远不要只靠在 System Prompt 里写“请你不要执行 DROP TABLE”来保证安全——Prompt 是概率性的，而 `beforeToolCall` 返回 `ToolCallDecision.block(...)` 是 **100% 确定性的代码级门禁**，底层 SQL 方法根本不会被调用。

---

## 3. 课后动手扩展题

1. 编写一个 `AuditLogExtension`，在 `beforeToolCall` 和 `afterToolResult` 中记录每次工具调用的参数与结果长度到 `List<String>`。
2. 思考：为什么多个 `afterToolResult` 扩展是按注册顺序串联执行（管道模式）的？如果第 1 个扩展把密钥脱敏了，第 2 个扩展拿到的是脱敏前还是脱敏后的文本？

---

**下一课预告（`lc4j/v07`）**：有了 `onContext` 和 `afterToolResult` 两把利器，我们马上用它们实现生产级 Agent 最核心的竞争力——**深度上下文工程（防孤儿裁剪、大输出截断与摘要压缩）**！
