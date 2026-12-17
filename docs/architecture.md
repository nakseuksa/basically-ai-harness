# Linux 内核启发的 AI Agent Harness 分层架构

本文档记录 `basically-ai-harness` 参照 Linux 内核架构与设计原则（《深入理解Linux内核》与《深入Linux内核架构》）完成重构后的整体分层、模块契约、核心不变量与取舍边界。

---

## 1. 设计原则：借鉴架构精髓，拒绝硬件拟态

本次重构遵循三条核心工程准则：

1. **机制与策略分离**：底层提供稳定机制（模型/平台规格、VFS 沙箱、设备撤销、钩子链），上层组合运行策略（M:N 路由策略、安全策略、上下文回收策略、业务校验与重试）。
2. **严格单向无环分层（DAG）**：低层绝不反向引用高层，内核绝不反向引用 `userland/`，由 [tests/dag-boundary.test.ts](../tests/dag-boundary.test.ts) 在 CI/单测中静态强校验。
3. **去 C 化务实建模**：只吸收在 AI Agent Harness 中有真实工程收益的 Linux 机制（正交组合、单调权限衰减、活跃撤销保护、优先级钩子链、成本加权 Shrinker、产生与安全边界投递分离），主动砍掉 C/硬件历史包袱（如 4KB 页表、僵尸态、64 位 POSIX 信号掩码、主次设备号）。

---

## 2. 11 个顶层目录与分层依赖图

```mermaid
flowchart TD
  L5["Layer 5 · userland/\nhn-upvoter · coding-agent · eval · showcase"]
  L4["Layer 4 · init/\nbootKernel · ModuleManager · PID 1 Supervisor"]
  L3["Layer 3 · kernel/\nAgentTask · rlimit · StopControl · ipc · Pi Exec Bridge"]
  L2["Layer 2 · drivers/\nManagedDevice · ResourceTable · browser · workspace"]
  L1c["Layer 1c · fs/\nVFS · path-lookup · LocalSandboxFs · MemoryFs · MountTable"]
  L1b1["Layer 1b · topology/\nM:N SupplyRegistry · CapabilityMerger · TopologyRouter · ComputeRuntime"]
  L1b2["Layer 1b · security/\nACL_MASK · SecurityGate · sql-readonly · redactor · url-allowlist"]
  L1b3["Layer 1b · mm/\nContextAddressSpace · SummarySwapCache · Shrinkers · ReclaimEngine"]
  L1a["Layer 1a · audit/\nAuditContext · traceId · Causal AuxData · Trace Formatter"]
  L0a["Layer 0 · arch/\ngeneric · models · providers(openai-compat, openrouter, um)"]
  L0b["Layer 0 · lib/\nerrno · HookChain · BoundedLruCache · text"]

  L5 --> L4
  L4 --> L3
  L3 --> L2
  L3 --> L1b1
  L3 --> L1b2
  L3 --> L1b3
  L3 --> L1a
  L2 --> L1c
  L1c --> L0b
  L1b1 --> L0a
  L1b1 --> L1a
  L1b2 --> L1a
  L1b3 --> L1a
  L1a --> L0b
  L0a --> L0b
```

---

## 3. 子系统设计要点与核心不变量

### 3.1 `lib/`（Layer 0 · 公共原语）
- [`lib/errno.ts`](../lib/errno.ts)：统一结构化错误码 `KernelError`（`EPERM`、`EACCES`、`ENOENT`、`ELOOP`、`ENODEV`、`EROFS`、`EFBIG`、`EINVAL`、`ETIMEDOUT`、`ECANCELED`、`EBUSY` 等）。
- [`lib/hook-chain.ts`](../lib/hook-chain.ts)：借鉴 Linux Netfilter `nf_hook_ops` 的泛型优先级钩子链，明确裁决（`accept` / `modify` / `drop` / `stolen`）与确定性优先级阶梯：
  `SECURITY (-200) < MM_COMPACT (-150) < RLIMIT (-100) < MM_TRUNCATE (0) < MM_TRIM (100) < USER (150) < AUDIT (200)`。
- [`lib/lru-cache.ts`](../lib/lru-cache.ts) & [`lib/text.ts`](../lib/text.ts)：有界 LRU 缓存、头尾截断（70%+20%）与 Unicode 边界感知词元匹配（AUD-029）。

### 3.2 `arch/` 与 `topology/`（Layer 0 / Layer 1b · M:N 算力抽象与路由）
- **`arch/`（纯静态机制，零向上依赖）**：
  - `arch/models/`：厂商无关的逻辑模型规格（`canonicalId`、别名、固有 `contextWindow`/`maxTokens`/`reasoning`/模型勘误）；
  - `arch/providers/`：彼此完全隔离的供应商平台实现（`openai-compat`、`openrouter`、`um` 离线虚拟 CPU），各自封装协议、认证探测、`checkBugs()`（含 AUD-024 远端缺密钥 fail-fast 与 slug 警告）及自带供给声明。
- **`topology/`（平级动态 M:N 路由层）**：
  - `SupplyRegistry`：支持 O(1) 双向查询（1 Provider → 多 Model、1 Model → 多 Provider）与 `wireModelId` 反向定位；
  - `capabilities.ts`：能力交集合并（`min(model, providerOverride)`）与勘误并集；
  - `TopologyRouter` & `ComputeRuntime`：支持 `priority` / `cost-first` / `local-first` / 自定义策略与 `RouteFilter`（`minContextWindow`、`localOnly` 等），内部统一封装单个 Pi `ModelRuntime`（同时服务 Agent 会话与 Eval 单轮调用）。

### 3.3 `audit/`（Layer 1a · 正交审计子系统）
- 借鉴 Linux `audit_context`：`forkChild()` 继承不可变 `traceId`（类比 `loginuid`）并形成父子嵌套调用树；
- `recordAux(toolCallId, aux)` 将内核/业务注入事件（如 `harness_auto_login`）绑定到源工具调用 ID，从结构上保证因果轨迹顺序（AUD-014）；
- 支持 first-match-wins 过滤规则与关闭零记录短路。

### 3.4 `security/`（Layer 1b · 权限天花板与边界门禁）
- `acl.ts`：借鉴 POSIX `ACL_MASK`，`attenuateCapabilities()` 严格取交集，子任务权限只减不增；
- `gate.ts`：在 `HOOK_PRIORITY.SECURITY (-200)` 执行入口能力检查/SQL 只读门禁（拒绝时向 `audit/` 写 AVC 记录且绝不执行底层工具）和出口链式脱敏（早于 `mm/` 截断与历史入库）；`fork()` 自动继承父安全策略（AUD-022）。

### 3.5 `mm/`（Layer 1b · 上下文虚拟内存与回收）
- `ContextAddressSpace`：锚定最新真实用户任务为 `PINNED`（AUD-004），将并行工具调用与结果作为不可拆分原子组向前回退对齐（AUD-005）；
- `SummarySwapCache`：基于 `BoundedLruCache` 的有界摘要换出缓存，自定义摘要器失败时自动降级到 `deterministicSummarizer`（AUD-021），并显式标注 `untrusted historical log`；
- `ReclaimEngine`：按 `seeks` 成本编排 `truncate`（1）→ `compaction`（2）→ `window`（4）三类 Shrinker。

### 3.6 `fs/` 与 `drivers/`（Layer 1c / Layer 2 · VFS 沙箱与设备撤销）
- **`fs/`**：`path-lookup.ts` 统一阻断 `../` 越界与符号链接物理逃逸（AUD-003），放行合法 `..foo`（AUD-033）并防 `-ELOOP`；`LocalSandboxFs` 提供忽略目录/二进制过滤（AUD-020）与重叠检测 + 临时文件 `rename` 原子写（AUD-019）；`MemoryFs` 与 `MountTable` 支持纯内存沙箱和 `mountReadOnly`（`-EROFS`）。
- **`drivers/`**：`ManagedDevice` 借鉴 `sysfs_dirent.s_active`，`close()` 立即置为 `revoking` 拒绝新操作（`-ENODEV`）并等待在途操作排空；`ResourceTable` 区分 `owned`（任务退出 LIFO 自动释放）与 `borrowed`（子任务绝不关闭父资源）；`drivers/browser/` 完全剥离 HN 业务逻辑，成为通用浏览器外设驱动。

### 3.7 `kernel/` 与 `init/`（Layer 3 / Layer 4 · 任务内核与启动监管）
- **`kernel/`**：精简正交组合 `AgentTask`、`ResourceLimits` 单调继承、`StopControl`（产生与安全检查点投递分离、多信号优先级仲裁、`AUD-006` 末轮最终答案保护、父子级联取消）、`kernel/ipc/` 子智能体委派与部分发现回传（AUD-022），以及 `kernel/exec/pi-bridge.ts` 将上述全部子系统编译到 `@earendil-works/pi-coding-agent` 的隔离 `AgentSession`。
- **`init/`**：`ModuleManager` 负责依赖/反向依赖校验与逆序卸载，`bootKernel()` 统一装配 `HarnessKernel`，`init/supervisor.ts`（PID 1 监管器）统一浏览器与代码沙箱的“执行 → Verify → 诊断反馈重试”闭环（支持 Job 级与 Attempt 级两类资源作用域）。

### 3.8 `userland/`（Layer 5 · 纯业务应用）
- `userland/hn-upvoter/`：本地 HN 靶场、DOM 故事提取、点赞早停与白名单自动登录钩子、`verifySuccessfulUpvote` 与 CLI 入口；
- `userland/coding-agent/`：沙箱代码修复工作流与 CLI 入口；
- `userland/eval/`：幻觉陷阱模型评测与单用例异常/超时隔离的 Agent 轨迹回归套件（AUD-034）；
- `userland/showcase/`：强类型、嵌套 Schema、动态工厂、并行批量与除零自愈工具示例集。
