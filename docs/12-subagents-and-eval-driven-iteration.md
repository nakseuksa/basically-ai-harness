# 第 12 课：子智能体上下文隔离与 Agent 轨迹回归评测闭环

> **对应阶段 Tag**：`spring-ai/v12`
> **查看本阶增量**：`git diff spring-ai/v11 spring-ai/v12 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson12SubAgentAndHarnessEvalTest"`

---

## 1. 上一步的痛点

经过前 11 课，你已经拥有了一套完整的生产级单智能体 Harness。但迈向大型真实项目时，还有最后两道坎：
1. **探索污染主对话**：为了修一个 Bug，Agent 可能需要先翻 10 个文件、做 5 次 `grep`。如果全放在主会话里，还没开始写代码，上下文窗口就已经被海量搜索结果塞爆了。
2. **不敢重构 Harness**：当你优化了裁剪策略、调整了工具描述、更换了底层模型后，如何确定没有把原本能跑通的场景改坏？

---

## 2. 本阶双终极模式

### 2.1 子智能体上下文隔离（`SubAgentTool`）
“子智能体”听起来神秘，在代码层面其实极其优雅：**把一个只读工具白名单 + 独立步数预算的 `AgentLoop` 包装成主智能体的一个普通工具 `delegate_subtask(goal)`！**
- 子智能体在独立会话中疯狂翻文件、跑多轮检索；
- 返回给主会话的，只有 1 条精炼的 `[SubAgent Report]`。

### 2.2 首尾呼应：用 Eval 驱动 Agent Harness 持续进化（`AgentEvalRunner`）
回顾第 01 课我们从 `Eval Harness` 出发，在第 12 课我们把 `Eval` 升级为面向完整智能体轨迹的 `AgentEvalRunner`：
- 不仅看最终答案，还校验**轨迹合规性（是否调用了必需工具）**、**步数预算（`iterations <= maxAllowedIterations`）**、**工具出错数**与**护栏触发次数**。
- 这正是 Mitchell Hashimoto 所说的 Harness Engineering 闭环：**每遇到一次线上翻车，就把它沉淀成一条 `AgentEvalCase`，加固 Harness，然后跑通全量回归！**

---

## 3. 三技术栈架构与语义横向对照（`langChain4j` vs `spring-ai` vs `pi-sdk`）

| 维度 | `langChain4j` | `spring-ai` | `pi-sdk` |
|---|---|---|---|
| **扩展切面管线顺序** | `Compaction -> Guardrail -> Trim -> Trace -> LLM` | `Compaction(+100) -> Guardrail(+150) -> Trim(+200) -> Trace(+300) -> LLM` | `Compaction -> Guardrail -> Trim -> Trace -> LLM` |
| **最终回答轮护栏** | 仅在 `onContext` 评估，绝不吞最终答案 | 仅在调用模型前评估，绝不吞最终答案 | `turn_end` 仅对含工具调用轮次评估，绝不吞最终答案 |
| **工具错误判定** | 抛异常 / 未知工具 / `Block` 记错（不按 `"Error:"` 前缀误判） | 抛异常 / `Block` 记错 | 框架 `event.isError`（含抛异常与 `block: true`） |
| **`contextSize` 指标** | 裁剪后发往模型的非 System 消息数 | 裁剪后发往模型的非 System 消息数 | 裁剪后发往模型的消息数 |
| **多轮会话记忆粒度** | 全量 `history`（含工具调用与结果） | `MessageChatMemoryAdvisor` 默认仅保留 user + final assistant（单轮工具交互留存于 `ToolCallingAdvisor` 内，不污染长期记忆，且已过滤护栏合成消息） | `SessionManager` 完整会话消息树（含工具调用与结果） |
| **真实浏览器 E2E 联调** | `./gradlew e2eTest` | `./gradlew e2eTest` | `npm run test:e2e` |

---

## 4. 恭喜通关！接下来的进阶路线

你已经通过 `spring-ai/v01` ～ `spring-ai/v12` 走完了现代 AI Harness Engineering 的全部核心版图！接下来你可以：
1. 运行 `./gradlew e2eTest`，亲眼验证真实 Headless Playwright 浏览器在内置 `LocalHnServer` 上完成自动登录、投票回放与状态校验闭环。
2. 切换到 `spring-ai` 分支（`spring-ai/v01` ～ `spring-ai/v12`），对比看 Spring AI 2.0 如何用 `CallAdvisor` 责任链与 `ToolCallback` 装饰器表达完全相同的 12 阶思想。
3. 切换到 `pi-sdk` 分支（`pi-sdk/v01` ～ `pi-sdk/v12`），对比看 TypeScript Pi SDK 的事件驱动与 `ExtensionFactory` 架构。
4. 把 `.env.example` 复制为 `.env`，填入你的 DeepSeek / 通义千问 / Ollama / OpenRouter 配置，依次跑通 `./gradlew runEval`、`./gradlew runAgent`、`./gradlew runCodingAgent`！
