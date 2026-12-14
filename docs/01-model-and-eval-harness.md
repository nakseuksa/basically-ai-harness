# 第 01 课（Pi SDK）：统一模型接口与 Eval Harness

> **对应阶段 Tag**：`pi-sdk/v01`
> **查看本阶增量**：`git diff 0 pi-sdk/v01 -- agent/ eval/`
> **运行本课单测**：`npx tsx --test tests/01-model-and-eval.test.ts`

---

## 1. 上一步的痛点（为什么先建 Eval 再建 Agent？）

刚开始用大模型写工具时，最容易踩的两个坑：
1. **每次测试都要联网花钱且结果飘忽不定**：缺少确定性替身（`fauxProvider()`），导致写完代码不敢做自动化回归测试。
2. **凭感觉调 Prompt**：换模型或改提示词全靠肉眼看两三条例子，没有固定数据集（`Dataset`）和可复现打分器（`Scorers`），悄悄退化根本发现不了。

---

## 2. 本阶核心架构

```
eval/1-dataset.ts (8 道内置幻觉陷阱题)
        │
        ▼
eval/4-runner.ts :: runEval(cases, model, scorer, models)
        │
        ├── eval/2-model.ts :: createEvalModels(env)
        │      ├── openrouterProvider()            ← 支持 OpenRouter
        │      └── createOpenAiCompatibleProvider() ← 注册 openai-completions（DeepSeek / 通义 / Ollama）
        │
        └── eval/3-scorers.ts :: containsToken(actual, expected / trap)
               ├── 英文数字词归一化（zero..twenty -> 0..20）
               └── 词边界正则匹配（防止 "12" 误匹配 "2"，防止 "13" 同时命中 "3" 与陷阱 "1"）
```

### 跨栈差异导读（Pi SDK vs LangChain4j vs Spring AI）
- **Pi AI**：内置 `fauxProvider()` 零依赖测试替身；用 `createProvider` 注册 `openai-completions` 兼容层，把 `resolveEndpointConfig(env)` 解析出的 `baseUrl` 和 `apiKey`（含本地 Ollama 的 `"local-no-key"`）真正注入认证与流式管线。
- **Java 双栈**：分别通过 `FauxChatModel` 实现 LangChain4j / Spring AI 的 `ChatModel` 接口，端到端能力完全同构。

---

## 3. 常见坑

1. **忘记为 Eval 注册 `openai-compatible` Provider（AUD-025）**：Pi AI 内置的 `openaiProvider()` 默认走 OpenAI Responses API；对接 DeepSeek / 通义千问 / 本地 Ollama 时必须通过 `createProvider` 显式注册 `openai-completions` 并注入解析后的 `apiKey`。
2. **远端端点漏配密钥**：仅 `localhost` / `127.0.0.1` 允许省略 `OPENAI_API_KEY`；配置远端 `OPENAI_BASE_URL` 却没配密钥时应立刻 fail-fast 报错，绝不能把 `"local-no-key"` 发给第三方服务器。
3. **纯 `.includes()` 打分误判**：`"13".includes("3")` 与 `"13".includes("1")` 会同时为真，必须用词边界匹配并先做英文数字词归一化。

---

## 4. 课后动手扩展题

1. 在 `eval/1-dataset.ts` 中新增 2 道你业务领域的幻觉陷阱题，并用 `fauxProvider()` 编写离线测试断言 `fellForTrap`。
2. 用 `createEvalModels({ OPENAI_BASE_URL: "http://localhost:11434/v1" })` 调试观察 `models.getAuth("openai-compatible")` 返回的凭据对象。

---

**下一课预告（`pi-sdk/v02`）**：单次无状态调用搞定了，下一步我们用 `createAgentSession` + `DefaultResourceLoader` 搭建有状态多轮对话会话，并把本机 `~/.pi/agent` 全局配置彻底隔离开！
