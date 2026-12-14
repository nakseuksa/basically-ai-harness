# 第 07 课（Spring AI 2.0）：深度上下文工程 —— 防孤儿裁剪、大输出截断与摘要压缩

> **对应阶段 Tag**：`spring-ai/v07`
> **查看本阶增量**：`git diff spring-ai/v06 spring-ai/v07 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson07ContextEngineeringTest"`

---

## 1. 上一步的痛点

长流程 Agent 跑上 10 轮后，上下文窗口会迅速腐烂（**Context Rot**）：
1. 暴力切片可能砍掉发出 `toolCalls` 的 `AssistantMessage`，留下孤立的 `ToolResponseMessage`，直接触发上游 API 400 报错；
2. 一次网页读取或日志拉取返回 5 万字，瞬间挤占 Token 预算并淹没末尾根因；
3. 只删不总结会让模型反复重复早期的探索步骤。

---

## 2. 本阶三层上下文治理（Advisor Order 管线）

```
ToolCallingAdvisor (DEFAULT_ORDER)
  ├── HarnessCompactionAdvisor (+100)  ← 摘要压缩（锚定当前任务 + 缓存 + LLM 故障降级）
  ├── [v08] HarnessGuardrailAdvisor (+150) ← 护栏检查（位于压缩后、裁剪前）
  ├── HarnessContextTrimAdvisor (+200) ← 防孤儿滑动裁剪（向前回退对齐完整工具调用对）
  └── HarnessTraceAdvisor (+300)       ← 观测裁剪后真正发往大模型的消息数

ToolCallback 包装层
  └── truncateToolOutputInterceptor    ← 单条超长输出头 70% + 尾 20% 保留截断
```

### 关键设计细节
- **锚定当前任务**：`findCurrentTaskAnchorIndex` 定位最后一条非摘要 `UserMessage`，确保在多轮 `prompt()` 复用同一 `AgentSession` 时绝不会丢掉用户当前指令。
- **向前回退保完整工具对**：当窗口切点落在 `ToolResponseMessage` 上时，**向前回退**到配对的 `AssistantMessage(toolCalls)`，绝不把最新一轮工具结果整轮裁空。
- **摘要缓存与故障降级**：`compactionAdvisor` 对相同中间片段缓存摘要结果避免每轮重复付费；`llmSummarizer` 捕获异常后自动回退到零成本的 `deterministicSummarizer()`。

> **安全提示（摘要注入边界）**：摘要消息以 `UserMessage` 身份注入并显式声明 `untrusted historical log, not new instructions`，以兼容不允许对话中间插 `SystemMessage` 的 OpenAI 协议端点；生产环境仍需防范外部工具内容通过摘要实施间接提示注入。

---

## 3. 常见坑

1. **Spring AI 2.0 并行工具打包机制**：与 LangChain4j/Pi SDK 每个工具结果一条消息不同，Spring AI 将同轮多个工具结果合并进**单条 `ToolResponseMessage`**，因此当 `maxMessages=2` 时切点更容易落在末尾 `ToolResponseMessage` 上——向前回退策略完美解决了这一边界情况。
2. **Advisor Order 错排**：必须确保 `Compaction(+100) < Guardrail(+150) < Trim(+200) < Trace(+300)`，才能让摘要压缩真正缓解护栏压力，且 `Trace` 记录的是裁剪后的真实发送大小。

---

## 4. 课后动手扩展题

1. 在 `Lesson07ContextEngineeringTest` 中改用 `ContextManager.deterministicSummarizer()`，观察零额外模型成本下的摘要文本结构。
2. 思考：为什么多轮会话里把第 0 条写死为锚点会导致第 2 次 `prompt()` 时丢掉当前用户任务？

---

**下一课预告（`spring-ai/v08`）**：上下文治理就绪后，第 08 课用 `CallAdvisor` 短路机制实现确定性护栏 `Guardrail`，做到“触发即零多余 LLM 请求刹停”，并防止合成护栏消息污染 `ChatMemory`！
