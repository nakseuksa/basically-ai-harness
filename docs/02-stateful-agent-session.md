# 第 02 课：最简有状态会话 `AgentSession`（多轮记忆与生命周期）

> **对应阶段 Tag**：`lc4j/v02`
> **查看本阶增量**：`git diff lc4j/v01 lc4j/v02 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson02StatefulSessionTest"`

---

## 1. 上一步的痛点

在 `lc4j/v01` 中，每次调用 `model.chat(request)` 都是**无状态（Stateless）**的：大模型本身没有任何记忆，第 2 轮请求如果不把第 1 轮的问答重新发给它，它就会立刻“失忆”。

直接把 `List<ChatMessage>` 散落在业务代码里会带来 3 个典型问题：
1. 每次手动拼装 `SystemMessage` + 历史消息，容易把 `SystemMessage` 重复写进历史。
2. 多个任务或用户容易共用同一个消息列表导致上下文“串台”。
3. 会话结束没有明确边界，后续挂接监听器、浏览器、文件句柄时极易泄漏资源。

---

## 2. 本阶架构演进（故意保持极简！）

本阶只引入不到 100 行的 `AgentSession`，暂不加入工具、事件或扩展，先看清**有状态会话的本质**：

```
session.prompt("我叫什么？")
   │
   ├─► 1. 检查 !disposed
   ├─► 2. history.add(UserMessage)
   ├─► 3. 临时拼装 wireMessages = [SystemMessage] + history
   ├─► 4. model.chat(wireMessages) -> AiMessage
   └─► 5. history.add(AiMessage)
```

> **设计细节**：`SystemMessage` **不存入** `history`，而是在每次发出 `ChatRequest` 时动态拼在头部。这样到了第 7 课做历史窗口裁剪时，系统指令永远不会被误删。

---

## 3. 初学者常见踩坑

1. **直接把内部 `ArrayList` 暴露给外部**：注意 `messages()` 返回的是 `List.copyOf(history)`（不可变快照），防止调用方意外篡改会话状态。
2. **忘记释放会话**：实现 `AutoCloseable` 后配合 Java `try (AgentSession session = ...) {}`，无论中间是否抛异常，退出块必然自动 `close()`。

---

## 4. 课后动手扩展题

1. 给 `AgentSession` 新增一个 `clearHistory()` 方法，清空对话历史但保留 `systemPrompt`，并补充一个单测验证清空后不会携带旧消息。
2. 给 `AgentSession` 加上一个只读的 `sessionId()`（UUID），在日志中区分不同并发会话。

---

**下一课预告（`lc4j/v03`）**：现在的会话只能“动嘴”不能“动手”。下一阶我们将把 `AgentSession` 升级为真正的 **工具调用循环（Tool Loop）**，并深入学习如何设计高质量、防呆的强类型工具。
