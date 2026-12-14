# 第 08 课（Pi SDK）：确定性护栏与提前刹停（Guardrails）

> **对应阶段 Tag**：`pi-sdk/v08`
> **查看本阶增量**：`git diff pi-sdk/v07 pi-sdk/v08 -- agent/`
> **运行本课单测**：`npx tsx --test tests/08-guardrails-and-early-stop.test.ts`

---

## 1. 学习目标

把 LLM 放进自主工具循环里后，失控模式非常明确：死循环轮询、上下文雪崩、上游故障引发连续报错，或者目标明明已经达成却多花一轮做无意义的“礼貌总结”。本课你将学会用函数式可组合护栏给循环套上确定性的“刹车系统”：

1. 用纯函数 `GuardrailFn` + `combineGuardrails(...)` 组合 4 类核心护栏；
2. 理解**护栏在扩展管线中的精确位置**（先于 `Trim`，确保 `maxMessages` 不被窗口裁剪静默吞掉）；
3. 掌握边界语义：模型在最后一轮直接给出文本答案时**绝不触发 `maxIterations` 吞掉正确答案**；
4. 用 `stopAfterUpvote` 实现目标达成瞬间 `ctx.abort()`，零多余模型调用。

---

## 2. 四种可组合护栏与统一管线顺序

[`agent/4-guardrails.ts`](../agent/4-guardrails.ts) 定义了完全解耦的护栏组合子：

| 护栏函数 | 触发条件 | `stoppedBy` | 工程价值 |
|---|---|---|---|
| `maxIterations(limit)` | 工具循环已完成轮次 `>= limit` | `"guardrail"` | 防止模型陷入无限思考/轮询死循环 |
| `maxMessages(limit)` | 工作集消息总数 `> limit` | `"guardrail"` | 控制单次任务成本上限 |
| `maxConsecutiveToolErrors(limit)` | 连续 `tool_result.isError === true` 达到 `limit`（成功即归零） | `"guardrail"` | 上游服务宕机或工具持续报错时快速熔断 |
| `stopAfterUpvote(getter)` | 领域状态已确认点赞完成 | `"success"` | 目标达成立即终止，省去多余的总结请求 |

### 为什么管线顺序必须是 `Compaction -> Guardrail -> Truncate/Trim -> Trace -> LLM`？

这是一个极其隐蔽但致命的架构细节：
- 如果把 `Trim(20)` 放在 `Guardrail(50)` 之前，`Trim` 每次都把消息裁到 20 条，那么在 `context` 钩子里 `maxMessages(50)` 永远看不到超过 20 条的消息，护栏形同虚设！
- 在 [`agent/5-loop.ts`](../agent/5-loop.ts) 中，我们将扩展顺序统一为（与 Java 版 LangChain4j / Spring AI 完全同构）：
  1. 用户扩展（如 `Compaction` / SQL 门禁 / 脱敏）；
  2. `createGuardrailsExtension`（在裁剪前检查未裁剪工作集预算）；
  3. `createToolOutputTruncateExtension` + `createContextTrimExtension`；
  4. `postContextSizeTracker`（记录裁剪后真正发往模型的 `contextSize`）。

### 为什么“最终文本回答轮”不能触发 `maxIterations`？

假设 `maxIterations(2)`：
- 第 1 轮：模型调用 `check_status`（`toolResults.length === 1`）→ `completedIterations = 1 < 2`，放行；
- 第 2 轮：模型不再调用工具，直接输出最终答案 `"任务已完成，结果=42"`（`toolResults.length === 0`）。

此时循环已经自然结束，**不会再发起第 3 次 LLM 调用**。如果在 `turn_end` 中无条件评估 `completedIterations >= 2`，就会把模型辛辛苦苦算出来的正确答案覆盖成 `Guardrail: reached iteration limit (2)`！因此 `turn_end` 明确检查 `if (event.toolResults.length === 0) return;`。

---

## 3. 代码结构导读

- [`agent/4-guardrails.ts`](../agent/4-guardrails.ts)：实现 `maxIterations`、`maxMessages`、`maxConsecutiveToolErrors`、`stopAfterUpvote`、`combineGuardrails` 及 `createGuardrailsExtension`。
- [`agent/5-loop.ts`](../agent/5-loop.ts)：接入护栏扩展、统一扩展管线顺序，并引入 `afterToolExecution(toolName)` 扩展接口（跳过 `event.isError` 且在 `tool_execution_end` 紧随主事件写入 `Trace`，确保因果顺序不倒置）。
- [`tests/08-guardrails-and-early-stop.test.ts`](../tests/08-guardrails-and-early-stop.test.ts)：验证 4 类基础护栏（`8.1`–`8.4`）以及 2 项关键回归测试（`8.5` 最终答案不被 `maxIterations` 吞掉、`8.6` `maxContextMessages < maxMessages` 时护栏仍能正确熔断）。

---

## 4. 动手练习

1. 编写一个自定义护栏 `maxDurationMs(timeoutMs: number)`：记录启动时间戳，一旦耗时超过阈值立即返回 `{ ok: false, kind: "guardrail", reason: ... }`，并通过 `combineGuardrails()` 与 `defaultGuardrails` 组合。
2. 观察 `8.3` 与 `6.1`：当 `tool_call` 权限门禁返回 `{ block: true, reason }` 时，Pi SDK 会生成 `isError: true` 的 `toolResult`，因此连续多次触碰安全门禁也会触发 `maxConsecutiveToolErrors` 熔断器。思考这样设计对防止越权试探攻击的好处。
