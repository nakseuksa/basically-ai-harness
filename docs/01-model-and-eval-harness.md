# 第 01 课（Spring AI 2.0）：统一模型接口与 Eval Harness

> **对应阶段 Tag**：`spring-ai/v01`
> **查看本阶增量**：`git diff 0 spring-ai/v01 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson01ModelAndEvalTest"`

---

## 1. 上一步的痛点（为什么先写 Eval 再写 Agent？）

初级程序员上手做 AI 应用时，最容易陷入两个坑：
1. **调一次 API 要花钱、等网络、结果还不稳定**：如果连单元测试都要连真实大模型，稍微改两行代码就不敢跑测试，更没法做回归验证。
2. **凭感觉调 Prompt**：改了系统提示词或换了一个模型后，拿肉眼看两三个例子觉得“好像变聪明了”，实际上在老题上悄悄退化了。

因此，AI Harness 工程的第一块基石一定是：**可替换的离线模型替身（`FauxChatModel`） + 可量化的评测底座（`Eval Harness`）**。

---

## 2. 本阶核心架构

```
Dataset.CASES (8 道内置幻觉陷阱题)
        │
        ▼
EvalRunner.runEval(cases, modelName, ChatModel, Scorer)
        │
        ├── EvalModel.callModel(model, input)
        │      └── ChatClient.create(model).prompt().system(...).user(...).call().content()
        │
        └── Scorers.containsToken(actual, expected / trap)
               ├── 英文数字词归一化（"Three" -> "3", "twenty" -> "20"）
               └── 边界感知匹配（防止 "12" 误判包含 "2"，防止 "13" 同时命中 "3" 与陷阱 "1"）
```

### 跨栈差异导读（Spring AI 2.0 vs LangChain4j vs Pi SDK）
- **模型抽象**：Spring AI 2.0 用流式 `ChatClient.create(chatModel).prompt()...call().content()` 包装底层 `ChatModel`；LangChain4j 使用显式 `ChatRequest.builder()`；Pi SDK 使用无状态 `models.completeSimple(...)`。
- **多端点工厂**：`ModelFactory` 优先识别 `OPENAI_BASE_URL` / `OPENAI_API_KEY`（支持 DeepSeek、通义千问、硅基流动、本地 Ollama），仅允许 `localhost`/`127.0.0.1` 省略密钥，远端端点缺密钥时立刻报错避免静默发送占位符；未配置时回退到 `OPENROUTER_API_KEY`。

---

## 3. 常见坑

1. **全局残留 `OPENAI_API_KEY` 覆盖 OpenRouter**：终端里若提前导出了 `OPENAI_API_KEY`，`ModelFactory` 会优先走 OpenAI 端点而非 OpenRouter；启动时注意看 `[ModelFactory] provider=...` 诊断输出。
2. **用纯子串 `.contains()` 给数字打分**：答案 `"13"` 用纯子串匹配会同时命中 `expected="3"` 和 `trap="1"`，必须使用边界感知匹配并先做数字词归一化。

---

## 4. 课后动手扩展题

1. 在 `Dataset.CASES` 中增加 2 道你所在业务领域的常见幻觉陷阱题，运行 `./gradlew test` 观察 `trapCount`。
2. 对比 `git show lc4j/v01:src/main/java/com/harness/eval/EvalModel.java`，感受 LangChain4j `ChatRequest` 与 Spring AI 2.0 `ChatClient` 的 API 风格差异。

---

**下一课预告（`spring-ai/v02`）**：单次问答评测搞定了，但如果用户连续追问 3 轮，如何不靠手写拼接、用 Spring AI 2.0 原生 `MessageChatMemoryAdvisor` 实现有状态多轮会话？
