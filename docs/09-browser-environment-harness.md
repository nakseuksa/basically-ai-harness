# 第 09 课（Pi SDK）：浏览器环境托管、安全自动登录与本地 Web 靶场

> **对应阶段 Tag**：`pi-sdk/v09`
> **查看本阶增量**：`git diff pi-sdk/v08 pi-sdk/v09 -- agent/ web/`
> **运行本课单测**：`npx tsx --test tests/09-browser-environment-harness.test.ts`

---

## 1. 学习目标

把智能体接入真实浏览器（Playwright）后，问题不再局限于模型本身，而是扩展到了**外部有状态环境的托管、鉴权安全边界以及可复现测试靶场**。本课你将构建一个完整的浏览器 Harness：

1. 用 `try / finally { await session.close(); }` 托管浏览器生命周期，彻底杜绝僵尸 Chromium 进程；
2. 编写零外部依赖的本地靶场 [`startLocalHnServer()`](../web/local-hn-server.ts)，复刻 Hacker News 的 `.athing` DOM、`.nosee` 样式、302 登录跳转与登录后投票回放；
3. 在 Harness 层拦截认证重定向，通过**严格域名/路径白名单**防止向第三方页面泄漏凭据；
4. 用“事件时序对齐”与“陷阱文章识别”堵死假阳性提前刹停。

---

## 2. 核心架构：为什么认证与生命周期必须归 Harness，而不是归 LLM？

```
                    ┌──────────────────────────────────────────┐
                    │              runHarness()                │
                    │  1. session.open() -> try ... finally    │
                    │  2. afterToolExecution(toolName):        │
                    │     - 仅限 browser_click/navigate        │
                    │     - isAllowedLoginUrl() 白名单校验      │
                    │     - 凭据绝不进入 Prompt / LLM 上下文     │
                    │  3. stopAfterUpvote() 结合陷阱表防误判     │
                    └──────────────────┬───────────────────────┘
                                       │
                  ┌────────────────────┴────────────────────┐
                  ▼                                         ▼
        BrowserSession (Playwright)              LocalHnServer (node:http)
        - HEADLESS 环境变量/无头自动探测            - .nosee CSS + storyId 校验
        - getAttribute 2s 短超时防御               - GET /login 隐藏字段透传 goto/id
        - getText 显式截断提示                     - POST /login 认证并回放投票 + HttpOnly
```

### 本课重点解决的 4 类生产级安全与工程隐患

1. **凭据防钓鱼白名单（[`isAllowedLoginUrl`](../agent/6-harness.ts)）**：
   绝不能用 `url.includes("login")` 判断是否自动填密——一旦网页上出现跳转到 `https://evil.com/login` 的恶意链接，模型点击后 Harness 就会把账号密码双手奉上。必须解析 `URL` 并强校验 `protocol`、`hostname` 白名单（`news.ycombinator.com` / `127.0.0.1` / `localhost`）以及精确 `pathname`（`/login` / `/vote`），且登录异常时显式返回 `isError: true` 的工具事件而不静默吞错。
2. **登录后投票回放（[`web/local-hn-server.ts`](../web/local-hn-server.ts)）**：
   点击 `/vote?id=102` 被 302 到 `/login?goto=vote&id=102` 后，登录表单通过 `<input type="hidden">` 透传 `goto` 与 `id`（且经过 HTML 转义防 XSS），认证成功后服务端自动回放投票并返回 `HttpOnly` Cookie，与真实站点行为保持一致。
3. **Trace 因果时序对齐（[`agent/5-loop.ts`](../agent/5-loop.ts)）**：
   `afterToolExecution` 产生的 `harness_auto_login` 事件先暂存，在 `tool_execution_end` 写入主点击事件 `browser_click` **之后**再追加，确保轨迹时间线忠实反映“先点击触发重定向 → 后自动登录恢复”。
4. **Playwright 无头与超时健壮性（[`agent/browser.ts`](../agent/browser.ts)）**：
   支持构造参数与 `HEADLESS` 环境变量（CI / 无图形 Linux 默认无头）、`getAttribute("id")` 限定 2s 超时避免卡死 30s、`getText()` 超 4000 字附带截断提示、`hasClass()` 按 `\s+` 切分。

---

## 3. 代码结构导读

- [`agent/browser.ts`](../agent/browser.ts)：Playwright 浏览器会话封装。
- [`agent/1-tools.ts`](../agent/1-tools.ts)：7 个串行浏览器工具；记录 `knownAlreadyVotedIds` 防止点击已投票陷阱文章误触发 `onUpvoteSuccess`，`FRONTPAGE_PATTERN` 兼容带 query/hash 的首页链接。
- [`agent/6-harness.ts`](../agent/6-harness.ts)：环境托管、白名单自动登录与护栏组合。
- [`web/local-hn-server.ts`](../web/local-hn-server.ts)：零依赖本地 HN 靶场（含 101 已投票陷阱、102/103 未投票目标）。
- [`agent/7-index.ts`](../agent/7-index.ts)：命令行启动入口，无 `TARGET_URL` 时自动拉起本地靶场。
- [`tests/09-browser-environment-harness.test.ts`](../tests/09-browser-environment-harness.test.ts)：验证成功链路、自动登录恢复与 Trace 顺序、靶场 HTTP 行为、以及第三方域名凭据拦截。

---

## 4. 动手练习

1. 观察 `tests/09-browser-environment-harness.test.ts` 的 `9.4`：如果攻击者构造了 `https://news.ycombinator.com.evil.com/login` 或 `https://news.ycombinator.com/item?id=login`，`isAllowedLoginUrl()` 会返回什么？为什么？
2. 思考：即使有 `onUpvoteSuccess` 钩子，模型仍然可能在各种奇怪的页面状态下宣称“我已经点完赞了”。第 10 课我们将引入独立于模型之外的 **Verify 校验器 + Feedback-Driven Retry** 闭环彻底解决这个问题。
