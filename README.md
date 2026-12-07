# basically-ai-harness

基于 **Java 21 + LangChain4j + Playwright** 实现的极简 AI Harness 示例项目，用于展示 **Eval Harness（模型评测框架）** 与 **Agent Harness（浏览器智能体框架）** 的核心架构，并附带 8 节可离线运行的 JUnit 5 教程测试。

## 核心模块

| 模块 | 路径 | 说明 |
|---|---|---|
| **Eval Harness** | `src/main/java/com/harness/eval/` | 基于 Java 21 虚拟线程并发评测多个 OpenRouter 模型，检验准确率与陷阱题 |
| **Agent Harness** | `src/main/java/com/harness/agent/` | 完整 Agent 生命周期：Playwright 浏览器环境（`AutoCloseable`）、7 个 `@Tool` 浏览器工具、上下文裁剪、生命周期扩展（`HarnessExtension`）、护栏（`Guardrail`）、密封事件流（`AgentEvent`）、结果校验与重试 |
| **离线教程测试** | `src/test/java/com/harness/` | `Lesson01`–`Lesson08`（共 20 个 JUnit 5 用例），基于 `FauxChatModel` 与 `MockBrowserSession`，无需 API Key 或真实浏览器 |

## 快速开始

### 环境要求

- **JDK 21+**（项目内置 Gradle Wrapper `./gradlew`，无需额外安装 Gradle）

### 1. 运行离线教程测试（零外部依赖）

```sh
# 运行全部 8 节教程测试
./gradlew test

# 运行单节测试
./gradlew test --tests "com.harness.Lesson06ExtensionsLifecycleTest"
```

### 2. 运行真实模型与浏览器示例

```sh
# 1. 配置环境变量
cp .env.example .env
# 在 .env 中填入 OPENROUTER_API_KEY（可选配置 MODEL、HN_USERNAME、HN_PASSWORD）

# 2. 首次运行需安装 Playwright Chromium
./gradlew installPlaywright

# 3. 运行 Eval Harness（多模型并发评测）
./gradlew runEval

# 4. 运行 Agent Harness（操作 Hacker News）
MODEL=openai/gpt-4o-mini ./gradlew runAgent
```

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `OPENROUTER_API_KEY` | 运行真实模型时必填 | OpenRouter API Key |
| `MODEL` | 否 | 覆盖 Agent 使用的 OpenRouter 模型 ID（默认 `openai/gpt-3.5-turbo-0613`） |
| `HN_USERNAME` / `HN_PASSWORD` | 否 | Hacker News 自动登录重定向凭据 |

## 分支说明

| 分支 | 技术栈 |
|---|---|
| `langChain4j`（默认） | Java 21 + LangChain4j + Playwright + Gradle |
| `spring-ai` | Java 21 + Spring AI 2.0 + Playwright + Gradle |
| `pi-sdk` | TypeScript + Pi SDK |
| `0` | 原始极简 TypeScript 版本 |

## License

[MIT](./LICENSE)
