# basically-ai-harness（Spring AI 2.0 12 阶渐进实战课）

> **“每当智能体犯错时，你不是让它‘再努力一点’，而是改造环境与底座，让它不可能再犯同样的错。”** —— Mitchell Hashimoto (*Harness Engineering*, 2026)

这是本仓库的 **Java 21 + Spring AI 2.0 + Playwright** 12 阶渐进实战分支（与 `langChain4j`、`pi-sdk` 分支保持 100% 同构的 12 阶教学路线）。

每一个阶段标签（`spring-ai/v01` ～ `spring-ai/v12`）都是**当前阶段最简、可秒级全绿运行**的代码快照，全面展示如何用 Spring AI 2.0 原生的 `ChatClient`、`ToolCallingAdvisor`、`MessageChatMemoryAdvisor`、`CallAdvisor` 责任链与 `ToolCallback` 装饰器构建生产级 AI Harness。

---

## 12 阶渐进学习路线图

| 阶段 Tag | 主题 | Spring AI 2.0 原生核心机制 | 配套手册与单测 |
|---|---|---|---|
| **`spring-ai/v01`** | 统一模型接口与 Eval Harness | 多端点 `OpenAiChatModel`（兼容 DeepSeek/通义/Ollama/OpenRouter）、`FauxChatModel` 离线替身、幻觉陷阱评测 | [第 01 课](./docs/01-model-and-eval-harness.md) · `Lesson01ModelAndEvalTest` |
| **`spring-ai/v02`** | 最简有状态会话 `AgentSession` | `ChatClient` + `MessageChatMemoryAdvisor` + `MessageWindowChatMemory` + `AutoCloseable` | [第 02 课](./docs/02-stateful-agent-session.md) · `Lesson02StatefulSessionTest` |
| **`spring-ai/v03`** | 工具工程（上）：强类型与白名单 | `@Tool` / `@ToolParam`、`ToolCallbacks.from()`、枚举防呆、嵌套 `record`/列表参数、Schema 自发现 | [第 03 课](./docs/03-typed-tools-and-isolation.md) · `Lesson03TypedToolsAndIsolationTest` |
| **`spring-ai/v04`** | 工具工程（下）：动态工具与自愈 | 编程式动态 `ToolCallback`、`ToolCallingAdvisor` 单轮多工具批量调用、`ToolInterceptor` 异常解包自愈 | [第 04 课](./docs/04-advanced-tool-patterns.md) · `Lesson04AdvancedToolPatternsTest` |
| **`spring-ai/v05`** | 密封事件流与结构化 `Trace` | Java 21 `sealed interface AgentEvent` + 内层 `HarnessTraceAdvisor` (`CallAdvisor`) + `AgentLoop` | [第 05 课](./docs/05-events-and-tracing.md) · `Lesson05EventsAndTracingTest` |
| **`spring-ai/v06`** | 微内核切面拦截与安全脱敏 | `ToolInterceptor` 装饰器（`beforeToolCall` SQL 门禁 + `afterToolResult` 链式脱敏） | [第 06 课](./docs/06-extensions-lifecycle.md) · `Lesson06ExtensionsLifecycleTest` |
| **`spring-ai/v07`** | 深度上下文工程 | `ContextManager.trimAdvisor` 防孤儿裁剪、超长工具输出头尾截断、`compactionAdvisor` 摘要压缩 | [第 07 课](./docs/07-context-engineering.md) · `Lesson07ContextEngineeringTest` |
| **`spring-ai/v08`** | 确定性护栏与提前刹停 | `Guardrail.asAdvisor`（`CallAdvisor` 短路返回合成回复，零多余 LLM 请求）、连错熔断与早停 | [第 08 课](./docs/08-guardrails-and-early-stop.md) · `Lesson08GuardrailsAndEarlyStopTest` |
| **`spring-ai/v09`** | 浏览器环境托管与本地 Web 靶场 | `try-with-resources` 托管 `BrowserEnvironment`、零依赖 `LocalHnServer`、自动登录重定向恢复 | [第 09 课](./docs/09-browser-environment-harness.md) · `Lesson09BrowserEnvironmentHarnessTest` |
| **`spring-ai/v10`** | 语义校验 `Verify` 与诊断反馈重试 | 护栏 vs 语义校验核心洞见 + 注入上次校验失败原因的 **Feedback-Driven Retry** | [第 10 课](./docs/10-verify-and-feedback-retry.md) · `Lesson10VerifyAndFeedbackRetryTest` |
| **`spring-ai/v11`** | 本地代码沙箱 Coding Harness | `WorkspaceEnvironment`（拦截 `../` 路径穿越）、`list_files`/`grep_search`/`read_file`/`replace_in_file` 校验修复闭环 | [第 11 课](./docs/11-coding-workspace-harness.md) · `Lesson11CodingWorkspaceHarnessTest` |
| **`spring-ai/v12`** | 子智能体隔离与轨迹回归评测 | `SubAgentTool` 只读子会话上下文隔离 + `AgentEvalRunner` 端到端批量回归评测 | [第 12 课](./docs/12-subagents-and-eval-driven-iteration.md) · `Lesson12SubAgentAndHarnessEvalTest` |

---

## 快速开始

```sh
# 零 API Key 运行全部离线教程测试
./gradlew test

# 切换任意阶段标签并查看相邻阶段演进 Diff
git checkout spring-ai/v03
git diff spring-ai/v02 spring-ai/v03 -- src/main/

# 回到 Spring AI 最新完整版
git checkout spring-ai
```

## 同构多技术栈分支对照

| 分支 | 技术栈 | 阶段标签范围 |
|---|---|---|
| `langChain4j`（默认） | Java 21 + LangChain4j + Playwright | `lc4j/v01` ～ `lc4j/v12` |
| `spring-ai`（当前） | Java 21 + Spring AI 2.0 + Playwright | `spring-ai/v01` ～ `spring-ai/v12` |
| `pi-sdk` | TypeScript + Pi SDK + Playwright | `pi-sdk/v01` ～ `pi-sdk/v12` |
| `0` | 原始极简 TypeScript 基线 | — |

---

## 常见问题与维护说明

- **依赖下载限流**：`build.gradle.kts` 已内置 Google Maven Central 镜像作为主备源；若国内网络仍较慢，可在 `~/.gradle/init.d/` 添加阿里云 Maven 镜像。
- **真实浏览器端到端测试（v12）**：默认 `./gradlew test` 跳过真实浏览器以保证秒级离线运行；如需对内置靶场 `LocalHnServer` 跑真实 Headless Chromium/Chrome 联调测试，执行 `./gradlew e2eTest`。
- **已有旧本地克隆的同步方式**：本仓库三个课程分支已按 12 阶段线性重整历史；若你此前已克隆过旧分支导致 `git pull` 分叉，请执行：
  ```sh
  git fetch --all --tags --force
  git reset --hard origin/spring-ai
  ```
