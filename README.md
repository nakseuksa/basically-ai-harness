# basically-ai-harness

> **“每当智能体犯错时，你不是让它‘再努力一点’，而是改造环境与底座，让它不可能再犯同样的错。”** —— Mitchell Hashimoto (*Harness Engineering*, 2026)

本项目是基于 **TypeScript + Pi SDK（`@earendil-works/pi-ai` & `@earendil-works/pi-coding-agent`）+ Playwright** 的 AI Agent Harness 工程底座，参照 **Linux 内核架构与分层设计原则** 重构为严格单向无环（DAG）的 11 层子系统架构。

详细架构设计与不变量说明请见 [docs/architecture.md](./docs/architecture.md)（历史 12 阶渐进教学手册保留在 `docs/01~12` 供对照参考）。

---

## 目录分层一览（Layer 0 → Layer 5）

| 层级 | 目录 | 核心职责 | 配套单测 |
|---|---|---|---|
| **Layer 0** | `lib/` | 标准错误码 `KernelError`、Netfilter 风格优先级 `HookChain`、有界 LRU、截断与边界词元匹配 | `tests/lib.test.ts` |
| **Layer 0** | `arch/` | 静态逻辑模型规格（`models/`）、相互隔离的厂商平台适配与自检（`providers/openai-compat`, `openrouter`, `um` 离线虚拟 CPU） | `tests/arch.test.ts` |
| **Layer 1a** | `audit/` | 正交 `AuditContext`（跨父子继承 `traceId`、嵌套树、因果序 `AuxData`、轨迹诊断摘要） | `tests/audit.test.ts` |
| **Layer 1b** | `topology/` | M:N 供给图 `SupplyRegistry`、能力交集/勘误合并、多源路由 `TopologyRouter` 与统一 `ComputeRuntime` | `tests/topology.test.ts` |
| **Layer 1b** | `security/` | `ACL_MASK` 单调权限衰减、`SecurityGate` 双向门禁、只读 SQL 门禁、链式脱敏、通用 URL 白名单 | `tests/security.test.ts` |
| **Layer 1b** | `mm/` | 上下文虚拟地址空间 `ContextAddressSpace`（锚定 + 并行工具原子块）、有界 `SummarySwapCache`、成本加权 `Shrinker` 回收 | `tests/mm.test.ts` |
| **Layer 1c** | `fs/` | 精炼 VFS 沙箱：`path-lookup`（路径穿越/符号链接防御）、`LocalSandboxFs`（原子写）、`MemoryFs`、`MountTable`（只读挂载 `-EROFS`） | `tests/fs.test.ts` |
| **Layer 2** | `drivers/` | `ManagedDevice` 活跃撤销保护（`-ENODEV`）、`ResourceTable`（`owned`/`borrowed` 自动释放）、纯浏览器与工作区驱动 | `tests/drivers.test.ts` |
| **Layer 3** | `kernel/` | 精简正交 `AgentTask`、`ResourceLimits`、`StopControl` 边界信号、`kernel/ipc/` 子智能体隔离委派、Pi `AgentSession` 执行桥接 | `tests/kernel.test.ts` |
| **Layer 4** | `init/` | `bootKernel()` 分阶段引导、`ModuleManager` 依赖管理、PID 1 通用 `Supervisor`（Verify + 诊断反馈重试闭环） | `tests/init.test.ts` |
| **Layer 5** | `userland/` | 纯用户态业务应用：`hn-upvoter`、`coding-agent`、`eval`、`showcase` | `tests/userland-*.test.ts` |
| **CI 守卫** | `tests/dag-boundary.test.ts` | 静态扫描全仓库 import，强校验无向上依赖、无跨 Provider 耦合、无内核向 `userland/` 泄漏 | `tests/dag-boundary.test.ts` |

---

## 快速开始

```sh
# 1. 安装依赖（以 package-lock.json 为唯一锁文件）
npm ci

# 2. TypeScript 严格类型检查
npm run typecheck

# 3. 零 API Key 运行全部离线内核与用户态单元测试（含 DAG 架构边界守卫）
npm test

# 4. 运行真实 Headless Chromium 端到端测试
npm run test:e2e

# 5. 运行用户态 CLI 示例（需在 .env 配置模型端点密钥）
npm run agent    # 本地 HN 靶场浏览器自动点赞与验证重试
npm run coding   # 本地沙箱代码 Bug 自动修复与验证重试
npm run eval     # 多模型幻觉陷阱横向评测
```

---

## 同构多技术栈分支对照

| 分支 | 技术栈 | 说明 |
|---|---|---|
| `langChain4j` | Java 21 + LangChain4j + Playwright | 12 阶课程基线 (`lc4j/v01` ～ `lc4j/v12`) |
| `spring-ai` | Java 21 + Spring AI 2.0 + Playwright | 12 阶课程基线 (`spring-ai/v01` ～ `spring-ai/v12`) |
| `pi-sdk`（当前） | TypeScript + Pi SDK + Playwright | Linux 启发式 11 层架构重构版 |
