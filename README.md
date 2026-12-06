# mini-ai-harness (Java 21 + LangChain4j + Playwright Edition)

A minimal Java 21 implementation of two kinds of AI harness — an **eval harness** and an **agent harness** — built with **LangChain4j**, **Playwright for Java**, and **Gradle**.

This branch (`langChain4j`) brings the exact harness engineering architecture of `mini-ai-harness` to the JVM, using idiomatic Java 21 features (`record`, `sealed interface`, exhaustive `switch` pattern matching, `AutoCloseable` / `try-with-resources`, and virtual threads) alongside an 8-lesson offline JUnit 5 tutorial suite.

---

## Architecture Mapping

| Layer | TypeScript (`pi-sdk` branch) | Java 21 (`langChain4j` branch) |
|---|---|---|
| **Model & Auth** | `@earendil-works/pi-ai` (`openrouterProvider`) | LangChain4j `ChatModel` + `OpenAiChatModel` (`ModelFactory.openRouter`) |
| **Tools** | `defineTool()` + `typebox` | LangChain4j `@Tool` / `@P` + `ToolDefinition` (`BrowserTools`) |
| **Environment** | `BrowserSession` + `try / finally` | `BrowserEnvironment extends AutoCloseable` + `try-with-resources` (`BrowserSession`) |
| **Context** | `DefaultResourceLoader` + `context` hook | `ContextManager` + `HarnessExtension.onContext` window trimming |
| **Extensions** | Pi `ExtensionFactory` (`tool_call`, `tool_result`, `context`, `turn_end`) | `HarnessExtension` interface (`beforeToolCall`, `afterToolResult`, `onContext`, `onTurnEnd`) |
| **Guardrails** | Composable `GuardrailFn` + `ctx.abort()` | `@FunctionalInterface Guardrail` + `Guardrail.asExtension(...)` |
| **Events** | `AgentSessionEvent` + `session.subscribe()` | Java 21 `sealed interface AgentEvent` + `AgentSession.subscribe()` |
| **Offline Tests** | `fauxProvider()` + `node:test` | `FauxChatModel implements ChatModel` + JUnit 5 (8 lessons, 20 tests) |

---

## Project Layout

```text
build.gradle.kts
settings.gradle.kts
src/
├── main/java/com/harness/
│   ├── eval/                          ← Eval Harness (LangChain4j ChatModel + Virtual Threads)
│   │   ├── TestCase.java
│   │   ├── Dataset.java
│   │   ├── EvalModel.java
│   │   ├── Scorers.java
│   │   ├── EvalRunner.java
│   │   └── EvalMain.java
│   └── agent/                         ← Agent Harness (LangChain4j + Playwright)
│       ├── BrowserEnvironment.java    ← AutoCloseable environment boundary
│       ├── BrowserSession.java        ← Playwright Chromium implementation
│       ├── ToolDefinition.java        ← LangChain4j ToolSpecification + ToolExecutor wrapper
│       ├── BrowserTools.java          ← 7 @Tool-annotated browser tools + hooks
│       ├── ModelFactory.java          ← OpenRouter OpenAiChatModel builder
│       ├── HarnessExtension.java      ← Lifecycle hooks (onContext/beforeToolCall/afterToolResult/onTurnEnd)
│       ├── ContextManager.java        ← System prompt + context trimming extension
│       ├── Guardrail.java             ← Composable guardrails + extension adapter
│       ├── AgentEvent.java            ← Java 21 sealed event hierarchy
│       ├── AgentSession.java          ← Stateful tool-calling session
│       ├── AgentLoop.java             ← Event-stream trace collector
│       ├── AgentHarness.java          ← Environment lifecycle, auto-login, verify, retry
│       └── AgentMain.java             ← Entrypoint
└── test/java/com/harness/             ← 8-lesson interactive offline JUnit 5 tutorial
    ├── support/FauxChatModel.java
    ├── support/MockBrowserSession.java
    ├── Lesson01ModelBasicsTest.java
    ├── Lesson02FirstSessionTest.java
    ├── Lesson03SystemPromptAndIsolationTest.java
    ├── Lesson04CustomToolsTest.java
    ├── Lesson05EventsAndTracingTest.java
    ├── Lesson06ExtensionsLifecycleTest.java
    ├── Lesson07GuardrailsAndEarlyStopTest.java
    └── Lesson08CompleteHarnessTest.java
```

---

## Quick Start

### 1. Run all 8 interactive lessons (no API key or browser needed!)

```sh
./gradlew test
```

Or run a single lesson:

```sh
./gradlew test --tests "com.harness.Lesson06ExtensionsLifecycleTest"
```

### 2. Run against real OpenRouter models & Chromium

```sh
cp .env.example .env
# add your OPENROUTER_API_KEY in .env

# Install Playwright Chromium binary once
./gradlew installPlaywright

# Run the Eval Harness
./gradlew runEval

# Run the Browser Agent Harness
MODEL=openai/gpt-4o-mini ./gradlew runAgent
```

---

## Requirements

- **JDK 21+**
- **Gradle Wrapper** included (`./gradlew`) — no separate Gradle installation needed.
