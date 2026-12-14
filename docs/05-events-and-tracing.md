# 第 05 课（Pi SDK）：事件流可观测性与结构化 `Trace`

> **对应阶段 Tag**：`pi-sdk/v05`
> **查看本阶增量**：`git diff pi-sdk/v04 pi-sdk/v05 -- agent/`
> **运行本课单测**：`npx tsx --test tests/05-events-and-tracing.test.ts`

---

## 1. 学习目标

智能体一旦进入多轮自主工具调用，黑盒打印 `console.log` 将完全无法排查“它到底调了什么参数、哪一轮开始跑偏、模型看到的上下文有多长”。本课你将学会构建 Harness 的可观测性底座：

1. 掌握 `session.subscribe()` 发布的完整生命周期事件顺序；
2. 编写 [`runLoop()`](../agent/5-loop.ts) 将零散事件归档为结构化的 `LoopResult`（含每轮 `LoopIteration` 与 `ToolEvent`）；
3. 通过管线末尾的 `context` 钩子记录**真正发给模型前的上下文条数** `contextSize`，为后续上下文裁剪与评测回归打下地基。

---

## 2. Pi SDK 会话生命周期事件模型

一次包含工具调用的 `session.prompt(task)` 会按严格顺序发射以下事件：

```
agent_start
  ├─ turn_start                （第 1 轮开始）
  │   ├─ [context 扩展钩子]     （记录裁剪后的 turnContextSize）
  │   ├─ message_end           （检查 stopReason === "error"）
  │   ├─ tool_execution_start  （缓存 toolCallId -> args）
  │   ├─ tool_execution_end    （组装 ToolEvent，含 result 与 isError）
  │   └─ turn_end              （归档本轮 LoopIteration，outcome="tool_calls"）
  ├─ turn_start                （第 2 轮开始）
  │   ├─ [context 扩展钩子]
  │   ├─ message_end
  │   └─ turn_end              （归档本轮 LoopIteration，outcome="answer"）
agent_end
```

### 为什么要在 `context` 钩子（而非仅在 `turn_start`）采样 `contextSize`？

`session.messages.length` 反映的是**全量原始历史**。当第 07 课引入滑动窗口裁剪或摘要压缩扩展后，真正发送给 LLM 的消息数会远小于 `session.messages.length`。把 `postContextSizeTracker` 放在扩展管线末尾，确保 `trace[i].contextSize` 永远记录模型本轮**实际收到**的上下文长度（与 Java 版 LangChain4j / Spring AI 的 `Trace` 处于管线末尾语义保持完全一致）。

---

## 3. 代码结构导读

- [`agent/5-loop.ts`](../agent/5-loop.ts)：
  - `ToolEvent` / `LoopIteration` / `LoopResult`：三栈统一的结构化轨迹数据结构；
  - `extractToolResultText()`：安全提取 Pi SDK 工具返回结构中的文本块；
  - `runLoop()`：封装隔离 `ResourceLoader`、创建会话、订阅事件、捕获模型级 `stopReason === "error"` 并确保在 `finally` 中 `unsubscribe()` 与 `session.dispose()`。
- [`tests/05-events-and-tracing.test.ts`](../tests/05-events-and-tracing.test.ts)：
  - `5.1`：验证事件流严格按 `agent_start -> turn_start -> tool_execution_start -> tool_execution_end -> turn_end -> ... -> agent_end` 顺序触发；
  - `5.2`：验证 `runLoop` 完整记录 `divide(10, 0)` 报错（`isError: true`）→ `divide(10, 2)` 自愈（`isError: false`）→ 最终作答（`outcome: "answer"`）三轮轨迹。

---

## 4. 动手练习

1. 在 `tests/05-events-and-tracing.test.ts` 中断言 `result.trace[0].contextSize`、`result.trace[1].contextSize` 与 `result.trace[2].contextSize` 的递增规律，解释为什么每执行一次工具调用，下一轮上下文条数至少增加 2 条（1 条 assistant toolCall + 1 条 toolResult）。
2. 为 `ToolEvent` 扩展一个可选的 `durationMs?: number` 字段，在 `tool_execution_start` 记录 `Date.now()` 并在 `tool_execution_end` 计算单次工具耗时。
