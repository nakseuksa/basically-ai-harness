# 第 10 课（Pi SDK）：语义校验 `Verify` 与诊断反馈重试

> **对应阶段 Tag**：`pi-sdk/v10`
> **查看本阶增量**：`git diff pi-sdk/v09 pi-sdk/v10 -- agent/`
> **运行本课单测**：`npx tsx --test tests/10-verify-and-feedback-retry.test.ts`

---

## 1. 学习目标

第 08 课的护栏（Guardrails）能防止智能体跑飞，但它回答不了最根本的业务问题：**“智能体真的把事办成了，还是在跳过工具瞎编，或者点错了已投票的陷阱文章？”** 本课将补上 Harness Engineering 最具含金量的闭环：

1. 区分 **Guardrails（运行期硬预算）** 与 **Verifier（事后确定性语义验收）**；
2. 编写能识破“点击已投票陷阱文章”和兼容 query/hash URL 的 [`verifySuccessfulUpvote()`](../agent/6-harness.ts)，以及在 [`agent/7-index.ts`](../agent/7-index.ts) 中直接校验服务端真实状态 `localServer.isVoted()`；
3. 实现 **Feedback-Driven Retry**：把上次失败原因 + 精简工具轨迹摘要（`summarizeTrace`）注入下一轮任务，驱动智能体自我修正。

---

## 2. Guardrails vs. Verify：核心架构洞见

| 维度 | Guardrails（护栏） | Verify（语义校验） |
|---|---|---|
| 触发时机 | 循环**执行中**（每轮 `context` / `turn_end`） | 单次 attempt **结束后** |
| 核心职责 | 控预算、防死循环、目标达成早停 | 独立核验**外部状态或工具轨迹是否真正达标** |
| 信任模型 | 不信任模型能自觉停手 | **绝不信任模型自然语言声称“我已完成”** |
| 失败动作 | 立刻 `ctx.abort()` 中断 | 生成诊断反馈，注入下一次 attempt（直至 `maxAttempts`） |

### 为什么不能只查“点了 `up_` 且回到首页”？

如果首页第 1 条文章 `101` 原本就是 `alreadyVoted: true`（陷阱文章），粗心的模型直接点击 `a[id="up_101"]` 也会回到 `/news`！
- **环境真值优先**（[`agent/7-index.ts`](../agent/7-index.ts)）：如果 Harness 掌握业务后端/数据库/本地靶场的读取权限，最可靠的验证器永远是直接查询环境真实状态（`localServer.isVoted("102")`）；
- **轨迹交叉校验兜底**（[`verifySuccessfulUpvote()`](../agent/6-harness.ts)）：无法直接查远端数据库时，先解析轨迹中的 `browser_get_stories` 输出构建 `alreadyVotedIds` 黑名单，拒绝把点击陷阱文章判为通过，并在反馈里直指错误：“Clicked story 41, which was already voted (alreadyVoted=true). Pick an unvoted story instead.”

---

## 3. 应用层校验重试 vs. 网络层重试 & 幂等性边界

在工程落地中，必须清楚区分两类重试：

1. **传输层瞬时重试**（第 02 课 `SettingsManager.retry: { maxRetries: 2 }`）：负责 429 限流、502/503 抖动等基础设施瞬时故障；
2. **应用层语义校验重试**（本课 `runHarness({ maxAttempts, verify })`）：负责模型漏调工具、点错元素、漏改代码等**语义未达标**，并在每次重试前通过 `buildAttemptTask()` 注入失败诊断与 `summarizeTrace()` 摘要；
3. **副作用幂等性警示**：本课每次 attempt 会创建全新的隔离浏览器会话；如果把 Feedback-Driven Retry 应用到**不可逆写操作**（如扣款、发邮件、提交生产订单），必须在工具或业务层设计幂等键（Idempotency Key），并在 `verify` 阶段检查是否已产生部分副作用，避免重试导致重复执行。

---

## 4. 代码结构导读

- [`agent/6-harness.ts`](../agent/6-harness.ts)：新增 `VerifyResult`、`summarizeTrace`、`buildAttemptTask`、`verifySuccessfulUpvote` 与 `maxAttempts` 重试循环（跨 attempt 复用同一个 `modelRuntime`）。
- [`agent/7-index.ts`](../agent/7-index.ts)：本地靶场入口接入基于 `localServer.isVoted()` 的真实状态验证器。
- [`tests/10-verify-and-feedback-retry.test.ts`](../tests/10-verify-and-feedback-retry.test.ts)：验证瞎编抓捕自愈（`10.1`）、超限如实失败（`10.2`）、点击已投票陷阱文章被拒判后自纠（`10.3`）、以及 `/news?p=1` 与轨迹摘要注入（`10.4`）。

---

## 5. 动手练习

1. 如果你在 `10.1` 中把 `maxAttempts` 改为 `1`，观察返回的 `result.verification.passed` 与 `result.attempts`。
2. 思考：如何把 `verify` 函数从“纯同步函数”升级为异步 `Promise<VerifyResult>`，以便在 `session.close()` 之前顺带再调一次 `session.hasClass('a[id="up_42"]', 'nosee')` 做 DOM 级终审？
