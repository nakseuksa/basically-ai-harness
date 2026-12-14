# 第 10 课：语义校验 `Verify` 与诊断反馈自愈重试（Feedback-Driven Retry）

> **对应阶段 Tag**：`spring-ai/v10`
> **查看本阶增量**：`git diff spring-ai/v09 spring-ai/v10 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson10VerifyAndFeedbackRetryTest"`

---

## 1. 本课程最重要的核心洞见：护栏 vs 语义校验

回顾第 08 课留下的思考题：
> 如果模型**根本没有调用任何浏览器工具**，直接张口胡说“我已经帮你点赞了第 1 篇文章！”，护栏会拦住它吗？

**答案是：不会！**
- **护栏（Guardrail）** 只能捕获**结构性故障**（步数超限、消息超限、连续报错）。
- **语义校验（Verify）** 才能捕获**答案与行为上的造假**（核对 Trace 或环境真实状态，确认动作是否真的发生）。

**二者缺一不可！**

---

## 2. 从“盲目重试”升级为“诊断反馈自愈重试”

很多初级框架的 retry 只是简单写一个 `for` 循环把一模一样的 `task` 再跑一遍。模型面对一模一样的输入，往往还会犯一模一样的错。

本阶在 `AgentHarness.buildAttemptTask(...)` 中把上一次校验失败的具体原因格式化后注入下一次重试的上下文：

```
Attempt 1 (跳过工具直接胡说)
   └─► Verify: ✗ FAIL — "No successful upvote click found in trace"
         └─► 开启全新的隔离 BrowserEnvironment
               └─► Attempt 2 注入: "[Harness Verification Feedback from Attempt 1] ..."
                     └─► 模型看到明确纠偏，老实调用浏览器工具 -> Verify: ✓ PASS!
```

---

## 3. 课后动手扩展题

1. 写一个组合校验器 `VerifyResult combine(Function... verifiers)`，同时要求：① Trace 中出现 `browser_get_stories`；② 出现成功的 `browser_click(up_...)`。
2. 思考：为什么每次重试都要在 `try (BrowserEnvironment browser = ...)` 里创建**全新的干净环境**，而不是复用上一次可能已经点乱的浏览器页面？

---

**下一课预告（`spring-ai/v11`）**：如何证明这套 Harness 架构不是只针对浏览器写的“一次性玩具”？第 11 课我们直接横向迁移到第二实战环境——**本地代码修复沙箱（Mini Coding Harness）**，亲手打造自己的迷你 Claude Code！
