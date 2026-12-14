# basically-ai-harness（LangChain4j 12 阶渐进实战课）

> **“每当智能体犯错时，你不是让它‘再努力一点’，而是改造环境与底座，让它不可能再犯同样的错。”** —— Mitchell Hashimoto (*Harness Engineering*, 2026)

这是一个面向**初级程序员**、基于 **Java 21 + LangChain4j + Playwright** 的 **AI Harness Engineering（智能体工程底座）** 12 阶渐进实战仓库。

项目采用 **单分支线性 Commit + 语义化 Tag（`lc4j/v01` ～ `lc4j/v12`）** 组织：每一个阶段标签都是**当前阶段最简、零多余抽象、可秒级全绿运行**的代码快照。你可以随时 `git checkout` 到任意阶段学习，也可以用 `git diff` 逐行看清每一层 Harness 抽象是如何被真实工程痛点“逼”出来的。

---

## 12 阶渐进学习路线图

### 第一篇：地基与工具工程（`v01` – `v04`）

| 阶段 Tag | 主题 | 你将掌握的核心能力 | 配套手册与单测 |
|---|---|---|---|
| **`lc4j/v01`** | 统一模型接口与 Eval Harness | 多端点 `ModelFactory`（兼容 DeepSeek/通义/Ollama/OpenRouter）、`FauxChatModel` 离线测试替身、幻觉陷阱数据集与并发评测 | [第 01 课](./docs/01-model-and-eval-harness.md) · `Lesson01ModelAndEvalTest` |
| **`lc4j/v02`** | 最简有状态会话 `AgentSession` | `AutoCloseable` 生命周期管理、多轮对话记忆、`SystemMessage` 控制、多会话状态隔离 | [第 02 课](./docs/02-stateful-agent-session.md) · `Lesson02StatefulSessionTest` |
| **`lc4j/v03`** | 工具工程（上）：强类型与白名单 | `@Tool`/`@P` 自动推导 JSON Schema、枚举防呆（Pokayoke）、嵌套 `record`/列表参数、Schema 自发现查询、工具白名单隔离 | [第 03 课](./docs/03-typed-tools-and-isolation.md) · `Lesson03TypedToolsAndIsolationTest` |
| **`lc4j/v04`** | 工具工程（下）：动态工具与自愈 | 运行期动态 JSON Schema 工具注册、**单轮多工具批量调用与 ID 对齐**、异常转可行动诊断消息（`Error + Hint`）触发模型自愈 | [第 04 课](./docs/04-advanced-tool-patterns.md) · `Lesson04AdvancedToolPatternsTest` |

### 第二篇：微内核可观测、上下文与护栏（`v05` – `v08`）

| 阶段 Tag | 主题 | 你将掌握的核心能力 | 配套手册与单测 |
|---|---|---|---|
| **`lc4j/v05`** | 密封事件流与结构化 `Trace` | Java 21 `sealed interface AgentEvent` 穷尽模式匹配、订阅机制、`AgentLoop` 采集结构化轮次轨迹 | [第 05 课](./docs/05-events-and-tracing.md) · `Lesson05EventsAndTracingTest` |
| **`lc4j/v06`** | 微内核扩展切面 `HarnessExtension` | 四大生命周期切面：`beforeToolCall` 权限门禁（阻断危险 SQL）、`afterToolResult` 密钥自动脱敏、多扩展组合顺序 | [第 06 课](./docs/06-extensions-lifecycle.md) · `Lesson06ExtensionsLifecycleTest` |
| **`lc4j/v07`** | 深度上下文工程 | 防孤儿 `ToolResult` 滑动裁剪、超长工具输出头尾保留截断、超阈值历史结构化摘要压缩（Compaction） | [第 07 课](./docs/07-context-engineering.md) · `Lesson07ContextEngineeringTest` |
| **`lc4j/v08`** | 确定性护栏与提前刹停 | 可组合 `Guardrail`：`maxIterations`、`maxMessages`、连错熔断 `maxConsecutiveToolErrors`、目标达成 `SUCCESS` 提前终止 | [第 08 课](./docs/08-guardrails-and-early-stop.md) · `Lesson08GuardrailsAndEarlyStopTest` |

### 第三篇：双环境托管与生产级闭环（`v09` – `v12`）

| 阶段 Tag | 主题 | 你将掌握的核心能力 | 配套手册与单测 |
|---|---|---|---|
| **`lc4j/v09`** | 浏览器环境托管与本地 Web 靶场 | `try-with-resources` 托管浏览器生命周期、零外网依赖 `LocalHnServer` 本地靶场、`afterToolResult` 自动登录重定向恢复 | [第 09 课](./docs/09-browser-environment-harness.md) · `Lesson09BrowserEnvironmentHarnessTest` |
| **`lc4j/v10`** | 语义校验 `Verify` 与诊断反馈重试 | 护栏 vs 语义校验核心洞见（抓捕跳过工具的幻觉）、将上次失败诊断原因注入下一轮重试的 **Feedback-Driven Retry** | [第 10 课](./docs/10-verify-and-feedback-retry.md) · `Lesson10VerifyAndFeedbackRetryTest` |
| **`lc4j/v11`** | 本地代码沙箱 Coding Harness | 安全工作区 `WorkspaceEnvironment`（拦截 `../` 路径穿越）、`list_files`/`grep_search`/`read_file`/`replace_in_file` 精确补丁与校验自修复 | [第 11 课](./docs/11-coding-workspace-harness.md) · `Lesson11CodingWorkspaceHarnessTest` |
| **`lc4j/v12`** | 子智能体隔离与轨迹回归评测 | `SubAgentTool` 隔离只读子会话防主上下文污染、`AgentEvalRunner` 端到端批量回归评测通过率与步数预算 | [第 12 课](./docs/12-subagents-and-eval-driven-iteration.md) · `Lesson12SubAgentAndHarnessEvalTest` |

---

## 高效学习工作流（如何配合 Git Tag 使用）

### 1. 零依赖离线运行（无需 API Key、无需外网）

```sh
# 运行当前阶段的全部离线教程测试（JDK 21+，内置 Gradle Wrapper）
./gradlew test

# 只运行某一课测试
./gradlew test --tests "com.harness.Lesson01ModelAndEvalTest"
```

### 2. 按阶段“穿越”并对比架构演进 Diff

```sh
# 查看全部 12 个阶段标签
git tag -l "lc4j/*"

# 切到第 1 课：此时代码库里只有最简模型调用与 Eval Harness，零干扰！
git checkout lc4j/v01
./gradlew test

# 切到第 3 课，查看从“纯对话会话”演进到“强类型工具循环”究竟改了哪些代码
git checkout lc4j/v03
git diff lc4j/v02 lc4j/v03 -- src/main/

# 学完回到最新完整版
git checkout langChain4j
```

> **动手练习技巧**：如果你想在 `lc4j/v03` 上做课后扩展题，建议先拉一个本地练习分支：`git switch -c my-practice-v03 lc4j/v03`，改完随时可以 `git checkout` 切回主线。

### 3. 连接真实大模型运行实战程序（可选）

复制 `.env.example` 为 `.env`，填入任意 OpenAI 协议兼容的密钥（DeepSeek / 通义千问 / 硅基流动 / OpenRouter）或本地 Ollama 地址：

```sh
cp .env.example .env

# 运行多模型幻觉评测（v01 起可用）
./gradlew runEval

# 安装 Chromium 并运行本地靶场浏览器 Agent（v09 起可用，默认免外网免账号）
./gradlew installPlaywright
./gradlew runAgent

# 运行本地代码沙箱 Coding Agent 自动修复 Bug（v11 起可用）
./gradlew runCodingAgent
```

---

## 同构多技术栈分支对照

本仓库同时提供 3 套完全同步的 12 阶演进分支（外加保留原始极简基线 `0`），学完 Java LangChain4j 后可直接横向对比 Spring AI 2.0 与 TypeScript Pi SDK 的原生实现：

| 分支 | 技术栈 | 阶段标签范围 | 核心扩展范式 |
|---|---|---|---|
| `langChain4j`（默认） | Java 21 + LangChain4j + Playwright + Gradle | `lc4j/v01` ～ `lc4j/v12` | 白盒 `AgentSession` + `HarnessExtension` |
| `spring-ai` | Java 21 + Spring AI 2.0 + Playwright + Gradle | `spring-ai/v01` ～ `spring-ai/v12` | `ChatClient` + `CallAdvisor` + `ToolInterceptor` |
| `pi-sdk` | TypeScript + Pi SDK + Playwright | `pi-sdk/v01` ～ `pi-sdk/v12` | `createAgentSession` + `ExtensionFactory` |
| `0` | 原始极简 TypeScript 基线 | — | 演讲原始最小原型 |

---

## 常见问题与维护说明

- **依赖下载限流**：`build.gradle.kts` 已内置 Google Maven Central 镜像作为主备源；若国内网络仍较慢，可在 `~/.gradle/init.d/` 添加阿里云 Maven 镜像。
- **真实浏览器端到端测试（v12）**：默认 `./gradlew test` 跳过真实浏览器以保证秒级离线运行；如需对本地靶场 `LocalHnServer` 运行真实 Headless Chromium/Chrome 联调测试，执行 `./gradlew e2eTest`。
- **已有旧本地克隆的同步方式**：本仓库三个课程分支已按 12 阶段线性重整历史；若你此前已克隆过旧分支导致 `git pull` 分叉，请执行：
  ```sh
  git fetch --all --tags --force
  git reset --hard origin/langChain4j
  ```

## License

[MIT](./LICENSE)
