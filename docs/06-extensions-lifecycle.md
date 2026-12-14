# 第 06 课（Pi SDK）：微内核扩展切面 `ExtensionFactory`

> **对应阶段 Tag**：`pi-sdk/v06`
> **查看本阶增量**：`git diff pi-sdk/v05 pi-sdk/v06 -- agent/`
> **运行本课单测**：`npx tsx --test tests/06-extensions-lifecycle.test.ts`

---

## 1. 学习目标

当你的智能体开始接入 SQL、外部 API 或内部配置系统时，如果把权限检查、敏感数据脱敏、上下文裁剪、护栏熔断全部硬编码塞进 `runLoop()`，主循环会迅速腐化为无法维护的“大泥球”。本课你将学会 Pi SDK 的核心微内核扩展模型：

1. 理解 `ExtensionFactory = (pi) => void` 如何以**横切关注点（AOP）**方式介入会话生命周期；
2. 用 `pi.on("tool_call")` 编写确定性权限门禁，在底层工具执行**之前**阻断危险调用；
3. 用 `pi.on("tool_result")` 编写可组合的链式脱敏管道，确保 API Key / 手机号等敏感数据在进入模型上下文前就被清除。

---

## 2. Pi SDK 扩展生命周期钩子全景

一个 `ExtensionFactory` 可以在不改动任何工具实现的前提下，向运行期注册多种拦截钩子：

| 钩子名称 | 触发时机 | 典型用途 |
|---|---|---|
| `context` | 每次发往 LLM 请求前 | 上下文裁剪、摘要压缩、Token/消息预算护栏、最终上下文计数 |
| `tool_call` | 底层工具 `execute()` 执行前 | 只读权限门禁、危险命令拦截（返回 `{ block: true, reason }`） |
| `tool_result` | 工具返回后、写入历史进入下一轮前 | PII/密钥脱敏、超大输出头尾截断、状态后置钩子（如自动登录） |
| `turn_end` | 每轮模型与工具调用结束后 | 迭代步数与连错计数护栏、提前刹停（`ctx.abort()`） |

### 链式组合的威力

在 [`tests/06-extensions-lifecycle.test.ts`](../tests/06-extensions-lifecycle.test.ts) 的 `6.2` 中，我们同时挂载了两个独立的脱敏扩展：

```ts
extensions: [
  createPatternRedactorExtension(/sk-[a-zA-Z0-9-]+/g, "[API_KEY_REDACTED]"),
  createPatternRedactorExtension(/1[3-9]\d{9}/g, "[PHONE_REDACTED]"),
]
```

Pi SDK 会按注册顺序把前一个 `tool_result` 钩子的输出传给下一个钩子，就像中间件管道一样，既解耦又易于单独单元测试。

---

## 3. 代码结构导读

- [`agent/extensions.ts`](../agent/extensions.ts)：
  - `createReadOnlySqlGateExtension(toolName)`：监听 `tool_call`，一旦命中 `DROP|DELETE|TRUNCATE|UPDATE|INSERT|ALTER|CREATE|GRANT|REVOKE` 等写操作关键词，立即返回 `{ block: true, reason }`，底层 `sqlTool.execute()` **一次都不会被调用**，同时把拒绝理由优雅地回传给模型，让模型改用只读 `SELECT` 完成任务。
  - `createPatternRedactorExtension(pattern, replacement)`：监听 `tool_result`，遍历文本块执行正则替换，绝不让明文凭据进入模型记忆或第三方推理服务日志。
- [`tests/06-extensions-lifecycle.test.ts`](../tests/06-extensions-lifecycle.test.ts)：
  - `6.1`：验证 `DROP TABLE users` 被直接拦截且 `executedSql` 只包含随后自纠的 `SELECT count(*) FROM users`；
  - `6.2`：验证双层脱敏链同时抹去 `sk-secret-999999` 与 `13812345678`，模型只能看到 `[API_KEY_REDACTED]` 和 `[PHONE_REDACTED]`。

> **安全边界提示**：本课的正则门禁旨在清晰演示 `tool_call` 拦截机制。在真实生产数据库中，正则黑名单容易被 SQL 注释、存储过程或方言绕过——生产级只读防线必须以**数据库只读账号权限 + SQL AST 语法解析器**为主，`tool_call` 扩展作为纵深防御的第一道快速失败门禁。

---

## 4. 动手练习

1. 编写一个 `createAuditLogExtension(records: string[])`，同时监听 `tool_call` 与 `tool_result`，记录每次调用的工具名和返回文本长度。
2. 思考：当 `createReadOnlySqlGateExtension` 返回 `{ block: true, reason }` 时，这笔被拦截的调用在 `tool_execution_end` 事件里是否会标记为 `isError: true`？它应该计入后续第 08 课的“连续工具报错熔断”吗？（答案将在第 08 课与第 12 课三栈对照表中揭晓。）
