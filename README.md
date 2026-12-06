# mini-ai-harness (Java 21 + Spring AI 2.0 + Playwright Edition)

A minimal Java 21 implementation of two kinds of AI harness — an **eval harness** and an **agent harness** — built natively on **Spring AI 2.0**, **Playwright for Java**, and **Gradle**.

Instead of writing a manual tool-calling `while` loop, this branch (`spring-ai`) lets Spring AI 2.0's own **`ChatClient`** + recursive **`ToolCallingAdvisor`** drive the agent loop, layering **`MessageChatMemoryAdvisor`** (outer memory), **`Guardrail` `CallAdvisor`** (inner short-circuiting safety checks), **`ContextManager` `CallAdvisor`** (inner window trimming), **`Trace` `CallAdvisor`** (real-time event stream), and **`ToolCallback` decorators** (permission gates, secret redaction, auto-login recovery).

---

## Architecture Comparison Across Branches

| Layer | TypeScript (`pi-sdk`) | Java (`langChain4j`) | Java (`spring-ai`) |
|---|---|---|---|
| **Model & Auth** | `@earendil-works/pi-ai` | LangChain4j `OpenAiChatModel` | Spring AI 2.0 `OpenAiChatModel` + `OpenAiChatOptions` (`ChatClient`) |
| **Tools** | `defineTool()` + `typebox` | `@Tool` / `@P` + `ToolDefinition` | Spring AI `@Tool` / `@ToolParam` + `ToolCallbacks.from(...)` |
| **Agent Loop** | Pi `createAgentSession()` | Custom `AgentSession` loop | Spring AI 2.0 built-in recursive **`ToolCallingAdvisor`** |
| **Multi-turn Memory** | `SessionManager.inMemory()` | `AgentSession` history list | **`MessageChatMemoryAdvisor`** + `MessageWindowChatMemory` |
| **Context Trim** | Pi `context` extension hook | `HarnessExtension.onContext` | Inner **`CallAdvisor`** (`order = DEFAULT_ORDER + 200`) |
| **Guardrails** | Pi extension calling `ctx.abort()` | `Guardrail` extension | Inner short-circuiting **`CallAdvisor`** (`order = DEFAULT_ORDER + 100`) |
| **Tool Interception** | Pi `tool_call` / `tool_result` | `HarnessExtension` hooks | **`ToolInterceptor`** wrapping each Spring AI `ToolCallback` |
| **Environment** | `BrowserSession` (`try/finally`) | `BrowserEnvironment` (`AutoCloseable`) | `BrowserEnvironment` (`AutoCloseable` + `try-with-resources`) |
| **Offline Tests** | `fauxProvider()` + `node:test` | `FauxChatModel` + JUnit 5 | `FauxChatModel implements ChatModel` + JUnit 5 (8 lessons, 20 tests) |

---

## Spring AI 2.0 Advisor Chain Order

```text
ChatClient.prompt(task)
  ├── [Outer] MessageChatMemoryAdvisor    (HIGHEST_PRECEDENCE + 200)  ← loads/saves multi-turn memory once
  └── [Loop]  ToolCallingAdvisor          (HIGHEST_PRECEDENCE + 300)  ← recursive tool-calling loop
        ├── [Inner 1] GuardrailAdvisor    (DEFAULT_ORDER + 100)       ← short-circuits before extra LLM calls
        ├── [Inner 2] ContextTrimAdvisor  (DEFAULT_ORDER + 200)       ← trims history before every LLM call
        ├── [Inner 3] TraceAdvisor        (DEFAULT_ORDER + 300)       ← emits sealed AgentEvent timeline
        ├── ChatModel.call(prompt)                                    ← OpenRouter (or FauxChatModel in tests)
        └── ToolCallback (wrapped by ToolInterceptor)                 ← permission gate, redaction, auto-login
```

---

## Quick Start

### 1. Run all 8 interactive lessons (no API key or browser needed!)

```sh
./gradlew test
```

Or run a single lesson:

```sh
./gradlew test --tests "com.harness.Lesson07GuardrailsAndEarlyStopTest"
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
