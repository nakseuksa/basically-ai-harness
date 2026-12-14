# 第 11 课：第二实战环境 —— 本地代码沙箱 Coding Harness

> **对应阶段 Tag**：`spring-ai/v11`
> **查看本阶增量**：`git diff spring-ai/v10 spring-ai/v11 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson11CodingWorkspaceHarnessTest"`

---

## 1. 为什么专门新增第二实战环境？

很多初学者学完浏览器 Agent 后会误以为“Harness 就是给浏览器写代码”。这一课我们用最直观的工程迁移证明：
**真正有价值的是通用 Harness 内核（`AgentSession` + `CallAdvisor` / `ToolInterceptor` + `ContextManager` + `Guardrail` + `Verify/Feedback Retry`），环境与工具只是可插拔的积木！**

| 维度 | 浏览器 Harness (`v09`–`v10`) | 代码沙箱 Coding Harness (`v11`) |
|---|---|---|
| **托管环境** | `BrowserEnvironment`（Playwright） | `WorkspaceEnvironment`（Java NIO 沙箱目录） |
| **安全边界** | 登录凭据由 Harness 托管不进 Prompt | `resolveSafePath()` 阻断 `../` 路径穿越 |
| **防呆工具** | `browser_get_stories` 结构化 JSON 替代乱糟糟纯文本 | `replace_in_file` 要求 `oldText` 唯一匹配，拒绝模糊误改 |
| **Verify 闭环** | 核对 Trace 点赞跳转落地页 | 检查修复后源码/测试断言，失败则把报错原因喂回下一轮 |

---

## 2. 现代 Coding Agent 编辑工具的核心秘密

观察 `WorkspaceEnvironment.replaceInFile()`：
- 当 `oldText` 找不到时，告诉模型：“请先调 `read_file` 查看准确行内容”。
- 当 `oldText` 在文件中出现多处时，**坚决拒绝替换**，并提示“请提供更多上下文行以保证匹配唯一”。

这正是 Claude Code、Cursor、Antigravity 等顶尖 Coding Agent 保持高编辑准确率的底层工程秘诀！

---

## 3. 课后动手扩展题

1. 为 `WorkspaceTools` 新增一个 `create_file(path, content)` 工具（同样必须经过 `resolveSafePath` 校验），并补充单元测试防止覆盖已存在文件。
2. 尝试给 `CodingHarness` 的 `AgentLoop` 挂上一个 `beforeToolCall` 权限门禁扩展，禁止模型修改 `.env` 或 `build.gradle.kts` 等受保护文件。

---

**最后一课预告（`spring-ai/v12`）**：当代码库越来越大，一次检索读 10 个文件会把主对话塞满；而且我们改了这么多 Harness 特性，怎么像软件工程做回归测试一样，批量量化评测 Agent 的通过率与步数成本？第 12 课收官闭环！
