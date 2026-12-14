# 第 08 课（Spring AI 2.0）：确定性护栏与 `CallAdvisor` 短路刹停

> **对应阶段 Tag**：`spring-ai/v08`
> **查看本阶增量**：`git diff spring-ai/v07 spring-ai/v08 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson08GuardrailsAndEarlyStopTest"`

---

## 1. 上一步的痛点

放任 Agent 在真实环境中自由循环，有三大失控风险：
1. **死循环烧钱包**：模型反复轮询不收尾，耗尽 API 额度。
2. **下游宕机撞墙**：接口连续返回 503，模型毫无意义地重试满 15 轮。
3. **画蛇添足**：关键业务目标（如点赞成功）已经达成，却还多发一次总结 LLM 请求。

---

## 2. 本阶核心架构：`CallAdvisor` 短路返回 + 记忆隔离

```
ToolCallingAdvisor (DEFAULT_ORDER)
   ├── HarnessCompactionAdvisor (+100)       ← 先压缩早期历史
   ├── HarnessGuardrailAdvisor  (+150)       ← 护栏判定（位于压缩之后、裁剪之前！）
   │      ├── Ok      -> chain.nextCall()
   │      └── Tripped -> 短路！直接返回带 SYNTHETIC_GUARDRAIL_KEY 标记的合成 AssistantMessage
   │                     (无 toolCalls -> ToolCallingAdvisor 立刻优雅退出，零多余 LLM 调用！)
   ├── HarnessContextTrimAdvisor (+200)
   └── HarnessTraceAdvisor      (+300)

AgentSession.chatMemory 过滤层
   └── 自动丢弃带 SYNTHETIC_GUARDRAIL_KEY 的合成消息，绝不污染下一轮对话记忆！
```

### 四大内置确定性护栏
- `maxIterations(limit)`：防死循环步数上限（若模型恰在第 `limit` 轮给出最终纯文本回答，不会再进入下一次 `adviseCall`，绝不吞掉正确答案）。
- `maxMessages(limit)`：位于 `Trim(+200)` 之前，准确守护未裁剪工作集规模。
- `maxConsecutiveToolErrors(limit)`：连续工具异常或权限拦截达到阈值即熔断，任意一次工具成功即清零。
- `stopWhen(...)` / `stopAfterUpvote(...)`：目标达成时返回 `AbortKind.SUCCESS`，省掉多余推理轮次。

---

## 3. 常见坑

1. **护栏合成消息污染 `ChatMemory`（AUD-008）**：如果不做过滤，外层 `MessageChatMemoryAdvisor` 会把 `"Guardrail: reached iteration limit"` 当成 AI 正常回复存进记忆，导致下一轮对话错乱。本课通过 `SYNTHETIC_GUARDRAIL_KEY` 元数据过滤器彻底隔离。
2. **护栏排在 Trim 之后导致 `maxMessages` 失效**：必须保持 `Guardrail(+150) < Trim(+200)`。

---

## 4. 课后动手扩展题

1. 用 `Guardrail.combine` 实现一个 `maxDuration(Duration limit)` 护栏并补充单测。
2. 思考（第 10 课核心伏笔）：如果模型第 1 轮根本不调任何工具，直接撒谎说“我已经完成任务了”，本课的所有护栏会拦截它吗？

---

**下一课预告（`spring-ai/v09`）**：微内核底座已全部就绪！下一课进入真实环境托管，用 `try-with-resources` + 内置 `LocalHnServer` 靶场跑通浏览器 Agent Harness！
