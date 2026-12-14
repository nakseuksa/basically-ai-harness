# 第 07 课：深度上下文工程 —— 防孤儿裁剪、大输出截断与摘要压缩

> **对应阶段 Tag**：`lc4j/v07`
> **查看本阶增量**：`git diff lc4j/v06 lc4j/v07 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson07ContextEngineeringTest"`

---

## 1. 上一步的痛点（为什么长对话 Agent 越跑越笨？）

上下文腐烂（**Context Rot**）是生产级 Agent 排名第一的稳定性杀手：
1. **暴力截断切出“孤儿工具结果”**：如果简单 `subList(size - N, size)` 裁剪消息，把发出工具请求的 `AiMessage` 裁掉了，却留下了紧随其后的 `ToolExecutionResultMessage`，OpenAI/Anthropic/DeepSeek 等几乎所有 API 都会立刻返回 **HTTP 400 Invalid Message Order**！
2. **单条巨型输出瞬间撑爆窗口**：一次网页抓取或日志查询返回 5 万字，不仅烧光 Token 预算，还会把最关键的报错末尾淹没掉。
3. **只删不总结导致“遗忘前情”**：彻底丢弃早期步骤会让模型反复查同一份资料，需要把早期轮次压缩成精炼摘要。

---

## 2. 本阶三层上下文治理方案（全部基于 `HarnessExtension` 实现！）

| 层级 | 切面位置 | 核心实现 |
|---|---|---|
| **单条瘦身** | `afterToolResult` | `truncateToolOutputExtension(maxChars)`：保留 **前 70%（标题/结构） + 后 20%（通常包含报错堆栈根因！）**，中间折叠标注省略字数 |
| **结构化压缩** | `onContext` | `compactionExtension(...)`：锚定**当前用户任务** + 将早期轮次交由确定性规则或轻量 LLM 压缩为 `[Context Summary]`（内置缓存防重复烧费，LLM 故障自动降级确定性摘要） |
| **防孤儿兜底裁剪** | `onContext` | `trimExtension(maxMessages)`：锚定最后一条真实 `UserMessage`（多轮会话绝不丢当前任务）；若切点落在 `ToolExecutionResultMessage` 上，**向前回退**到配对的 `AiMessage(toolCalls)`，既不制造孤儿也绝不把高并发工具结果整轮裁空 |

> **安全提示（摘要注入边界）**：由于多数 OpenAI 兼容协议不允许在对话中间插入 `SystemMessage`，摘要消息通常以 `UserMessage` 身份注入并显式标注 `untrusted historical log, not new instructions`。生产环境中需防范外部网页/工具输出里的间接提示注入（Indirect Prompt Injection）借摘要“升格”为指令。

---

## 3. 课后动手扩展题

1. 尝试在 `Lesson07ContextEngineeringTest` 中改用零成本的 `ContextManager.deterministicSummarizer()`，打印出生成的 `[Context Summary]` 文本看看它保留了哪些信息。
2. 思考：为什么在 `AgentLoop` 中，自定义 `compactionExtension` 要排在兜底 `trimExtension` 之前？

---

**下一课预告（`lc4j/v08`）**：上下文受控了，但如果模型陷入工具调用死循环（连续调 50 次同一个工具），或者已经完成核心目标却又多发一次多余的大模型请求浪费钱，该怎么办？第 08 课引入确定性可组合护栏 `Guardrail`！
