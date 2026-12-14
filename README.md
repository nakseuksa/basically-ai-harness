# basically-ai-harness（Pi SDK 12 阶渐进实战课）

> **“每当智能体犯错时，你不是让它‘再努力一点’，而是改造环境与底座，让它不可能再犯同样的错。”** —— Mitchell Hashimoto (*Harness Engineering*, 2026)

这是本仓库的 **TypeScript + Pi SDK（`@earendil-works/pi-ai` & `@earendil-works/pi-coding-agent`）+ Playwright** 12 阶渐进实战分支（与 `langChain4j`、`spring-ai` 保持 100% 同构的 12 阶教学路线）。

每一个阶段标签（`pi-sdk/v01` ～ `pi-sdk/v12`）都是**当前阶段最简、可秒级离线全绿运行**的代码快照，基于 Pi AI 官方内置 `fauxProvider()` 实现零 API Key、零网络、100% 可复现测试。

---

## 12 阶渐进学习路线图

| 阶段 Tag | 主题 | Pi SDK 原生核心机制 | 配套手册与单测 |
|---|---|---|---|
| **`pi-sdk/v01`** | 统一模型接口与 Eval Harness | 多端点解析（DeepSeek/通义/Ollama/OpenRouter）、`createModels()`、`fauxProvider()`、幻觉陷阱评测 | [第 01 课](./docs/01-model-and-eval-harness.md) · `tests/01-model-and-eval.test.ts` |
| **`pi-sdk/v02`** | 最简有状态会话 `AgentSession` | `createAgentSession()`、`SessionManager.inMemory()`、`DefaultResourceLoader` 环境隔离、`session.dispose()` | [第 02 课](./docs/02-stateful-agent-session.md) · `tests/02-stateful-session.test.ts` |
| **`pi-sdk/v03`** | 工具工程（上）：强类型与白名单 | `noTools: "builtin"` 隔离、`defineTool()` + `typebox`（Union 枚举防呆、嵌套 Object+Array、Schema 自发现） | [第 03 课](./docs/03-typed-tools-and-isolation.md) · `tests/03-typed-tools-and-isolation.test.ts` |
| **`pi-sdk/v04`** | 工具工程（下）：动态工具与自愈 | 运行期动态 Schema 工具工厂、单轮多 `fauxToolCall` 批量调用、`isError: true` 错误自愈 | [第 04 课](./docs/04-advanced-tool-patterns.md) · `tests/04-advanced-tool-patterns.test.ts` |
| **`pi-sdk/v05`** | 事件流与结构化 `Trace` | `session.subscribe()` 监听完整生命周期事件流 + `runLoop()` 构建结构化 `LoopResult.trace` | [第 05 课](./docs/05-events-and-tracing.md) · `tests/05-events-and-tracing.test.ts` |
| **`pi-sdk/v06`** | 微内核扩展切面 `ExtensionFactory` | `pi.on("tool_call")` 只读 SQL 权限门禁、`pi.on("tool_result")` 链式密钥与手机号脱敏 | [第 06 课](./docs/06-extensions-lifecycle.md) · `tests/06-extensions-lifecycle.test.ts` |
| **`pi-sdk/v07`** | 深度上下文工程 | `createContextTrimExtension` 防孤儿裁剪、`createToolOutputTruncateExtension` 头尾截断、`createCompactionExtension` 摘要压缩 | [第 07 课](./docs/07-context-engineering.md) · `tests/07-context-engineering.test.ts` |
| **`pi-sdk/v08`** | 确定性护栏与提前刹停 | `maxIterations`、`maxMessages`、`maxConsecutiveToolErrors`、`stopAfterUpvote` + `ctx.abort()` 零多余调用 | [第 08 课](./docs/08-guardrails-and-early-stop.md) · `tests/08-guardrails-and-early-stop.test.ts` |
| **`pi-sdk/v09`** | 浏览器环境托管与本地 Web 靶场 | `try/finally` 托管 `BrowserSession`、零依赖 `node:http` `LocalHnServer` 靶场、自动登录恢复 | [第 09 课](./docs/09-browser-environment-harness.md) · `tests/09-browser-environment-harness.test.ts` |
| **`pi-sdk/v10`** | 语义校验 `Verify` 与诊断反馈重试 | 护栏 vs 语义校验核心洞见 + 注入上次校验失败原因的 **Feedback-Driven Retry** | [第 10 课](./docs/10-verify-and-feedback-retry.md) · `tests/10-verify-and-feedback-retry.test.ts` |
| **`pi-sdk/v11`** | 本地代码沙箱 Coding Harness | `WorkspaceEnvironment`（拦截 `../` 路径穿越）、`list_files`/`grep_search`/`read_file`/`replace_in_file` 校验修复闭环 | [第 11 课](./docs/11-coding-workspace-harness.md) · `tests/11-coding-workspace-harness.test.ts` |
| **`pi-sdk/v12`** | 子智能体隔离与轨迹回归评测 | `createSubAgentTool()` 只读子会话上下文隔离 + `evaluateAgentSuite()` 轨迹回归评测 | [第 12 课](./docs/12-subagents-and-eval-driven-iteration.md) · `tests/12-subagent-and-harness-eval.test.ts` |

---

## 快速开始

```sh
# 1. 安装依赖（本仓库以 package-lock.json 为唯一锁文件）
npm ci

# 2. 零 API Key 运行全部离线教程测试
npm test

# 3. （v12 起）运行真实 Headless Chromium 端到端测试
npm run test:e2e

# 4. 切换任意阶段标签并查看相邻阶段演进 Diff
git checkout pi-sdk/v03
git diff pi-sdk/v02 pi-sdk/v03 -- agent/ tools/

# 5. 回到 Pi SDK 最新完整版
git checkout pi-sdk

# 若远端对教学阶段标签进行了修订重写，可用以下命令无冲突同步：
git fetch --all --tags --force && git reset --hard origin/pi-sdk
```

## 同构多技术栈分支对照

| 分支 | 技术栈 | 阶段标签范围 |
|---|---|---|
| `langChain4j`（默认） | Java 21 + LangChain4j + Playwright | `lc4j/v01` ～ `lc4j/v12` |
| `spring-ai` | Java 21 + Spring AI 2.0 + Playwright | `spring-ai/v01` ～ `spring-ai/v12` |
| `pi-sdk`（当前） | TypeScript + Pi SDK + Playwright | `pi-sdk/v01` ～ `pi-sdk/v12` |
| `0` | 原始极简 TypeScript 基线 | — |
