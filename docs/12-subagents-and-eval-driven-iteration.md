# 第 12 课（Pi SDK）：子智能体隔离、轨迹回归评测与三栈架构对照

> **对应阶段 Tag**：`pi-sdk/v12`
> **查看本阶增量**：`git diff pi-sdk/v11 pi-sdk/v12 -- subagent/ eval/ tests/`
> **运行本课单测**：`npx tsx --test tests/12-subagent-and-harness-eval.test.ts`
> **运行真实浏览器 E2E**：`npm run test:e2e`

---

## 1. 学习目标

走完第 01～11 课，你已经亲手把单次推理调用进化成了具备工具隔离、上下文工程、护栏熔断、环境托管与校验重试的完整 Harness。最后一课把整个课程画上闭环：

1. **子智能体上下文隔离（Sub-Agent Context Isolation）**：用 [`createSubAgentTool()`](../subagent/sub-agent-tool.ts) 把多步繁杂的只读代码调研封装成单个工具 `delegate_subtask`，只向主会话返还精炼结论，并防止无限递归与护栏截停丢失成果；
2. **Eval-Driven Harness 演进闭环**：用 [`evaluateAgentSuite()`](../eval/agent-eval-runner.ts) 批量回归评测完整 Agent 轨迹（通过率、迭代步数预算、工具报错、护栏熔断、单用例异常/超时隔离），回到第 01 课的评测起点，形成“发现失败 → 升级 Harness → 跑评测回归防退化”的飞轮；
3. **真实 Headless 浏览器 E2E 联调**：用 [`tests/e2e-browser.test.ts`](../tests/e2e-browser.test.ts)（`npm run test:e2e`）端到端驱动真实 Chromium 与 `LocalHnServer`，填平 Mock 单测与真实运行环境的最后一道鸿沟。

---

## 2. 子智能体隔离的 3 道生产加固

[`subagent/sub-agent-tool.ts`](../subagent/sub-agent-tool.ts) 将子智能体作为一个普通 `ToolDefinition` 暴露给主会话，同时加入三项关键防线：

1. **防无限递归**：构造 `createSubAgentTool` 时严格校验 `restrictedTools` 不能包含 `delegate_subtask` 本身，在组装期就 fail-fast；
2. **安全扩展可继承**：支持传入 `extensions?: ExtensionFactory[]`（例如第 06 课的脱敏管道或只读门禁），确保子智能体不会成为主会话安全边界的“后门”；
3. **护栏截停不丢成果**：如果子智能体在复杂仓库中触及 `maxIterations` 被护栏中断，不会只返回一个空泛的 `"Guardrail: reached iteration limit"`，而是从 `subResult.trace` 提取最近 2 条非报错工具发现拼入 `[Partial findings before guardrail stop]`，让主智能体仍能利用已有线索。

---

## 3. 轨迹回归评测与异常隔离

第 01 课的 `runEval` 只测单轮文本问答；第 12 课的 `evaluateAgentSuite` 面向完整的多轮智能体：

- 每个 `AgentEvalCase` 同时校验**语义正确性（`verify`）**与**步数效率预算（`maxAllowedIterations`）**；
- 统计 `passRate`、`avgIterations`、`totalToolErrors`、`guardrailTrips`；
- **异常与超时隔离**：单用例抛出未捕获异常或超时（`timeoutMs`）时，仅记录该用例 `FAIL`（`stoppedBy: "error"`），绝不中断整套回归测试。

---

## 4. 三技术栈（LangChain4j / Spring AI / Pi SDK）核心语义横向对照表

本仓库维护了三条 100% 课程同构的 12 阶分支。在经历全面工程打磨后，三栈的核心运行语义已高度对齐，框架固有差异明确记录如下：

| 机制维度 | `langChain4j` (Java 21) | `spring-ai` (Java 21) | `pi-sdk` (TypeScript) |
|---|---|---|---|
| **上下文扩展管线顺序** | `Compaction -> Guardrail -> Trim -> Trace -> LLM` | `Compaction(+100) -> Guardrail(+150) -> Trim(+200) -> Trace(+300) -> LLM` | `User Extensions(Compaction) -> Guardrail -> Truncate -> Trim -> Trace(contextSize) -> LLM` |
| **`Trace.contextSize` 含义** | 裁剪/压缩后实际发往 LLM 的消息数 | 裁剪/压缩后实际发往 LLM 的消息数 | 裁剪/压缩后实际发往 LLM 的消息数 |
| **最终文本回答轮 vs `maxIterations`** | 最终回答轮不触发护栏覆盖答案 | 护栏在模型调用前检查，不覆盖最终答案 | `turn_end` 在 `toolResults.length === 0` 时跳过，不覆盖最终答案 |
| **工具报错与 `Block` 判定** | 结构化 `isError` + 异常 + `Block` 计为错误（无文本前缀误判） | 异常 + `Decision.Block` 计为错误 | 异常 + `tool_call` `block: true` 产生 `isError: true` |
| **多轮会话记忆内容（框架固有差异）** | 全量 `List<ChatMessage>`（含工具调用与结果） | Spring AI `MessageChatMemoryAdvisor` 运行在 `ToolCallingAdvisor` 外层，跨 `prompt()` 默认仅持久化 `User + Final Assistant`（护栏短路合成消息已过滤不污染记忆） | `SessionManager.inMemory()` 全量会话树（含工具调用与结果） |
| **本地模型 / 自定义端点** | `ModelFactory` 仅允许 `localhost/127.0.0.1` 缺省 Key | `ModelFactory` 仅允许 `localhost/127.0.0.1` 缺省 Key | `createOpenAiCompatibleProvider` 注册 `openai-completions` 协议并注入解析后的 `apiKey`/`baseUrl` |
| **真实浏览器 E2E 命令** | `./gradlew e2eTest` | `./gradlew e2eTest` | `npm run test:e2e` |

---

## 5. 下一步探索建议

恭喜你通关全部 12 阶！接下来你可以把这套框架改造成自己的生产智能体：

1. 将 `WorkspaceEnvironment` 换成真实代码仓 + Docker 容器执行 `run_tests` 工具；
2. 把 `evaluateAgentSuite` 接入 GitHub Actions，每次改 Prompt、换模型或调裁剪窗口前先跑回归套件；
3. 在三个分支之间切换（`git checkout langChain4j` / `spring-ai` / `pi-sdk`），体会同一套 Harness 工程思想如何在不同语言与生态中保持架构不变形。
