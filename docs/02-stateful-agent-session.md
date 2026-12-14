# 第 02 课（Spring AI 2.0）：最简有状态会话 `AgentSession`

> **对应阶段 Tag**：`spring-ai/v02`
> **查看本阶增量**：`git diff spring-ai/v01 spring-ai/v02 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson02StatefulSessionTest"`

---

## 1. 上一步的痛点

底层的 `ChatModel` 是完全**无状态**的——你连续调用两次 `call()`，第二次大模型完全不记得第一次说过什么。如果业务代码自己到处维护 `List<Message>`，很快就会出现：
- 多个用户/任务的对话互相串线；
- 忘记在结束时释放历史，长期运行导致内存泄漏；
- 第 2 次 `prompt()` 失败时误读到第 1 次残留的 `lastAssistantText`。

---

## 2. 本阶核心架构：Advisor 自动装配记忆

```
session.prompt("我叫什么名字？")
        │
        ▼
  MessageChatMemoryAdvisor  ──▶ 1. 从 MessageWindowChatMemory(max=100) 读取历史
        │                       2. 将历史 + 本次 UserMessage 拼装进 Prompt
        ▼
    ChatModel.call()        ──▶ 返回 AssistantMessage
        │
        ▼
  MessageChatMemoryAdvisor  ──▶ 3. 将本轮问答写回 conversationId 对应的记忆槽位
```

### 跨栈差异导读（Spring AI 2.0 vs LangChain4j）
- **LangChain4j 分支**：在 `AgentSession` 中显式手写 `List<ChatMessage> history`，每一步全白盒掌控。
- **Spring AI 2.0 分支**：将“读取历史 → 注入 Prompt → 写回历史”声明式托管给 `MessageChatMemoryAdvisor` + `MessageWindowChatMemory`，通过每个会话独立的 `conversationId` 隔离状态，并在 `close()` 时调用 `chatMemory.clear(conversationId)` 释放内存。

---

## 3. 常见坑

1. **单会话并发调用 `prompt()`**：`AgentSession` 代表单线程串行会话，并发重入会破坏对话顺序；本实现通过 `inFlight` 守卫在并发误用时直接抛出 `IllegalStateException`。
2. **跨 `prompt()` 残留旧答案**：每次 `prompt()` 开头必须重置 `lastAssistantText = null`，防止本轮出错后上层拿到上一轮的过期文本。

---

## 4. 课后动手扩展题

1. 对比 `git show lc4j/v02:src/main/java/com/harness/agent/AgentSession.java` 与当前文件，总结“手写历史列表”和“Advisor 自动装配记忆”各自的优缺点。
2. 给 `AgentSession.Builder` 增加一个可配置的 `memoryWindowSize` 参数，替换写死的 `maxMessages(100)`。

---

**下一课预告（`spring-ai/v03`）**：对话有了记忆，如何让 Spring AI 2.0 把强类型 Java 方法自动暴露为大模型工具，并借助 `ToolCallingAdvisor` 自动驱动多轮 ReAct 工具循环？
