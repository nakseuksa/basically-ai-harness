# 第 11 课（Pi SDK）：横向迁移——本地代码沙箱 Coding Harness

> **对应阶段 Tag**：`pi-sdk/v11`
> **查看本阶增量**：`git diff pi-sdk/v10 pi-sdk/v11 -- coding/`
> **运行本课单测**：`npx tsx --test tests/11-coding-workspace-harness.test.ts`

---

## 1. 学习目标

前面 10 课我们围绕“浏览器操作”构建了完整的 Harness 底座（`runLoop` + 上下文工程 + 护栏 + 校验反馈重试）。本课将验证一套优秀 Harness 架构的真正价值——**横向迁移能力**：

> 无需修改 `agent/3-context.ts`、`agent/4-guardrails.ts`、`agent/5-loop.ts` 一行代码，只需把环境从 `BrowserSession` 换成 [`WorkspaceEnvironment`](../coding/workspace-env.ts)，把工具换成 4 个文件沙箱工具，就能在 100 行内构建一个带安全防线的 Coding Agent Harness！

---

## 2. Coding 沙箱环境的 5 道生产级安全防线

给 LLM 赋予读写本地文件的能力后，任何疏忽都可能导致敏感文件泄漏或破坏源码。[`coding/workspace-env.ts`](../coding/workspace-env.ts) 实现了 5 道纵深防线：

| 防线 | 防御目标 | 实现要点 |
|---|---|---|
| 1. 精确词法路径检查 | 阻断 `../../etc/passwd` 穿越，同时**不误杀**合法文件名 `..foo` | `rel === ".." \|\| rel.startsWith(".." + path.sep) \|\| path.isAbsolute(rel)` |
| 2. `fs.realpath()` 物理路径校验 | 彻底阻断通过符号链接（symlink）逃出工作区 | `resolveSafeRealPath()` 解析真实根路径与目标/最近存在祖先，越界立刻抛出 `Security violation` |
| 3. 健壮的文件枚举与正则检索 | 防止 `.git`/`node_modules`/大文件/二进制文件拖垮搜索或崩掉编码 | 跳过忽略目录与 symlink；跳过 >1 MB 与含 NUL 字节的二进制文件；限制 200 条命中；非法正则返回友好错误 |
| 4. 严格唯一匹配替换 + 原子写 | 防止模糊替换误改多处、防止重叠匹配歧义、防止半写损坏 | `indexOf(oldText, firstIdx + 1)` 捕获重叠匹配（如在 `"aaa"` 中找 `"aa"`）；同目录临时文件 + `fs.rename()` 原子落盘 |
| 5. 读取大小上限 | 防止单次 `read_file` 读入几十 MB 日志打爆内存 | `readFile()` 强制 2 MB 上限并给出可行动报错 |

---

## 3. 代码结构导读

- [`coding/workspace-env.ts`](../coding/workspace-env.ts)：托管式沙箱文件系统环境（`listFiles` / `grepSearch` / `readFile` / `replaceInFile` / `close`）。
- [`coding/workspace-tools.ts`](../coding/workspace-tools.ts)：拆分为 `createReadOnlyWorkspaceTools`（供第 12 课只读子智能体复用）与完整读写版 `createWorkspaceTools`。
- [`coding/coding-harness.ts`](../coding/coding-harness.ts)：复用同一 `WorkspaceEnvironment` 与 `modelRuntime` 执行 `maxAttempts` 次校验-诊断-修复闭环（注意：与浏览器每次重建会话不同，代码沙箱的磁盘改动会在同一工作区跨 attempt 保留，模型在第 2 次尝试时会看到上次留下的修改和诊断摘要）。
- [`coding/main.ts`](../coding/main.ts)：零污染临时沙箱命令行入口（`npm run coding`）。
- [`tests/11-coding-workspace-harness.test.ts`](../tests/11-coding-workspace-harness.test.ts)：验证基础安全拦截（`11.1`）、两轮自动修 Bug 闭环（`11.2`）以及 symlink 逃逸/`..foo` 放行/重叠匹配/二进制与 `.git` 跳过回归（`11.3`）。

---

## 4. 动手练习

1. 在 `tests/11-coding-workspace-harness.test.ts` 中尝试把一个外部目录通过 `fs.symlink` 挂载为工作区内的子目录 `linked_dir`，验证 `readFile("linked_dir/secret.txt")` 是否被 `resolveSafeRealPath()` 精准拦截。
2. 思考：如果给 Coding Agent 增加一个 `run_tests` 工具（执行 `npm test`），你会把什么安全限制放进 `ExtensionFactory`（例如超时时间、禁止联网、工作目录锁定）？
