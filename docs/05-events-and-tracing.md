# 第 05 课（Spring AI 2.0）：密封事件流、`HarnessTraceAdvisor` 与结构化 Trace

> **对应阶段 Tag**：`spring-ai/v05`
> **查看本阶增量**：`git diff spring-ai/v04 spring-ai/v05 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson05EventsAndTracingTest"`

---

## 1. 上一步的痛点

Spring AI 2.0 的 `ToolCallingAdvisor` 会自动循环调用工具直到拿到最终回答，这很省代码，但也带来一个工程难题：**一旦 Agent 跑了 8 步最后答错了，开发者根本不知道它中间到底发了几次请求、每次带了多少条消息、哪一步工具报错了！**

没有可观测性（Observability），就没有后续的调试、评测与护栏。

---

## 2. 本阶核心架构：用 `CallAdvisor` Order 切入循环内层

```
MessageChatMemoryAdvisor (外层记忆)
   └── ToolCallingAdvisor (order = DEFAULT_ORDER)     ← 外层工具循环引擎
          └── HarnessTraceAdvisor (order = +300)      ← 内层切面：每发一次 LLM 请求都经过这里！
                 ├── 发射 TurnStart(turnIndex, nonSystemCount)
                 ├── chain.nextCall(request)          ← 真正调用底层 ChatModel
                 └── 发射 AssistantResponse
          └── ToolCallback 包装层                     ← 每次工具执行前后发射 ToolExecutionStart / End
```

### 核心设计要点
1. **Java 21 `sealed interface AgentEvent`**：用密封接口定义 `AgentStart` / `TurnStart` / `AssistantResponse` / `ToolExecutionStart` / `ToolExecutionEnd` / `TurnEnd` / `AgentEnd` / `AgentSettled`，`switch` 模式匹配让编译器强制检查穷举。
2. **`try/finally` 生命周期保障**：即便模型抛出限流或超时异常，`finally` 也必然发射 `AgentEnd` 与 `AgentSettled`，监控订阅者绝不会悬空。
3. **`AgentLoop.run(...)`**：将底层事件流聚合为结构化 `LoopResult(answer, iterations, trace, stoppedBy)`，成为后续所有 Harness 能力（验证、评测、打印轨迹）的统一数据结构。

---

## 3. 常见坑

1. **`CallAdvisor` 的 `getOrder()` 写小了**：如果 `TraceAdvisor` 的 order 小于 `ToolCallingAdvisor.DEFAULT_ORDER`，它只会执行一次（包在循环外面），观测不到内部每一轮循环！必须设为 `DEFAULT_ORDER + 300` 才能挂载到循环内层且位于裁剪之后。
2. **`TurnEnd` 发射时机**：工具执行发生在 `chain.nextCall()` 返回后、`ToolCallingAdvisor` 下一次递归前，因此必须在下一轮 `adviseCall` 开始前或 `prompt()` 结束时 `flushPendingTurn()`，才能让 `ToolExecutionEnd` 归属到正确的 `Turn` 中。

---

## 4. 课后动手扩展题

1. 在 `AgentSession.subscribe(...)` 中挂载一个耗时统计监听器，记录每一轮 `TurnStart -> TurnEnd` 的毫秒耗时。
2. 对比 `git show lc4j/v05:src/main/java/com/harness/agent/AgentSession.java`，思考为什么 LangChain4j 白盒循环天然知道 `TurnEnd` 位置，而 Spring AI 需要借助 `flushPendingTurn()`。

---

**下一课预告（`spring-ai/v06`）**：能观测之后，下一步就是**拦截与改写**——如何在不修改工具业务代码的前提下，统一加上“高危 SQL 权限门禁”和“密钥/手机号自动脱敏管线”？
