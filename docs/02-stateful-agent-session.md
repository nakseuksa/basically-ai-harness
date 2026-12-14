# 第 02 课（Pi SDK）：有状态 `AgentSession` 与本机配置隔离

> **对应阶段 Tag**：`pi-sdk/v02`
> **查看本阶增量**：`git diff pi-sdk/v01 pi-sdk/v02 -- agent/`
> **运行本课单测**：`npx tsx --test tests/02-stateful-session.test.ts`

---

## 1. 学习目标

第 01 课的 `models.completeSimple()` 是**无状态**的单次推理调用。要让模型演进为能够多轮对话、持续执行工具的智能体，必须把“消息历史 + 运行配置 + 生命周期回收”封装成有状态会话。本课你将掌握：

1. 用 `createAgentSession()` 组装 Pi SDK 的最小有状态会话；
2. 用 `SessionManager.inMemory()` 与 `SettingsManager.inMemory()` 避免落盘副作用；
3. 用 `DefaultResourceLoader` 阻断本机 `~/.pi/agent` 隐式配置污染，确保开发机与 CI 行为一致；
4. 用 `try / finally { session.dispose(); }` 规范释放会话订阅与定时器资源。

---

## 2. 核心设计：为什么必须做环境隔离？

Pi Coding Agent 默认面向个人交互式 CLI，启动时会自动扫描 `~/.pi/agent` 下的个人扩展、技能（skills）、提示词模板与 `AGENTS.md` 上下文文件，并默认挂载文件读写 / Bash 等内置工具。

如果直接用于自动化 Harness，会出现两个典型工程故障：

- **“在我电脑上能跑”漂移**：开发者本机安装的全局扩展或提示词会悄悄改变模型行为，而 CI 机器上没有这些文件；
- **越权默认能力**：哪怕当前任务只需查数据库或点网页，内置 Shell 工具也会暴露给模型。

因此 [`createHarnessResourceLoader`](../agent/3-context.ts) 显式关掉所有自动发现开关：

| 选项 | 设置值 | 隔离目的 |
|---|---|---|
| `noExtensions` / `noSkills` | `true` | 只允许代码显式传入 `extensionFactories`，拒绝扫描本机插件 |
| `noPromptTemplates` / `noThemes` | `true` | 避免 CLI 模板或外观配置干扰运行期 |
| `noContextFiles` | `true` | 屏蔽仓库或上级目录中的 `AGENTS.md` / `CLAUDE.md` 自动注入 |
| `systemPromptOverride` | `() => systemPrompt` | 显式注入 Harness 自己的系统提示词 |
| `noTools: "all"`（或 `"builtin"`） | 会话选项 | 禁用内置编码工具（第 03 课将切到 `"builtin"` 并挂载白名单自定义工具） |

> **工程细节说明**：即便关闭了上述本机发现选项，Pi SDK 运行时仍可能在最终系统提示词尾部附加当前工作目录 `cwd` 等运行时元信息。因此若你的单测或评测需要校验系统提示词，应断言包含关系（`seenSystemPrompt.includes(customPrompt)`），并在需要完全固定路径时显式传入确定的 `cwd`。

---

## 3. 代码结构导读

- [`agent/3-context.ts`](../agent/3-context.ts)：
  - `createHarnessResourceLoader()`：构建并 `reload()` 隔离后的 `DefaultResourceLoader`；
  - `createSessionManager()`：创建纯内存 `SessionManager.inMemory(cwd)`，避免污染本机历史记录文件；
  - `createSettingsManager()`：关闭内置自动压缩（后续第 07 课由我们自己编写可控的上下文工程扩展），保留可控的基础重试策略。
- [`tests/02-stateful-session.test.ts`](../tests/02-stateful-session.test.ts)：
  - `2.1`：验证 `createAgentSession -> prompt -> getLastAssistantText -> dispose` 标准生命周期；
  - `2.2`：用 `fauxProvider` 的函数回调捕获每一轮模型实际看到的 `ctx.messages` 与 `getCurrentSystemPrompt(ctx.messages)`，证明多轮记忆与自定义系统提示词均准确生效。

---

## 4. 关键工程要点与常见陷阱

1. **必须调用 `await loader.reload()`**：`DefaultResourceLoader` 构造完后处于未加载状态，漏掉 `reload()` 会导致扩展和提示词覆盖不生效。
2. **必须 `try / finally { session.dispose(); }`**：一旦智能体执行中途抛错，不释放 session 会导致事件监听器或底层资源泄漏。
3. **测试隔离使用 `InMemoryCredentialStore` + `fauxProvider`**：把 `faux.provider` 注册到 `modelRuntime` 后，整个多轮会话完全离线运行，0ms 网络等待、100% 确定性。

---

## 5. 动手练习

1. 在 `tests/02-stateful-session.test.ts` 中新增第 3 轮对话，检查 `session.messages` 中 `user` 与 `assistant` 消息是否严格交替排列。
2. 尝试把 `createSettingsManager()` 中的 `retry.maxRetries` 改为 `0`，思考什么时候应该由底层 SDK 自动重试（429/5xx 瞬时网络错误），什么时候应该交给上层 Harness 做语义重试（第 10 课）。
