# 第 09 课：浏览器环境托管与内置本地 Web 靶场（`LocalHnServer`）

> **对应阶段 Tag**：`spring-ai/v09`
> **查看本阶增量**：`git diff spring-ai/v08 spring-ai/v09 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson09BrowserEnvironmentHarnessTest"`

---

## 1. 上一步的痛点

很多初级程序员写 Agent 时，习惯在某个工具方法里直接 `Playwright.create()` 打开浏览器——结果只要模型中途报错、超时或被护栏熔断，后台立刻留下一堆僵尸 Chromium 进程。

另一个现实学习痛点是：直接让 Agent 操作外网 Hacker News，既需要网络代理，又要注册真实 HN 账号，初学者很容易卡在环境配置上。

---

## 2. 本阶核心架构：Harness 托管环境生命周期

```
AgentHarness.runHarness()
  ├── try (BrowserEnvironment browser = factory.get())   ← Harness 打开环境
  │     ├── browser.open()
  │     ├── tools = BrowserTools.create(browser, hooks)  ← 工具只借用环境，绝不管开关
  │     ├── afterToolExecution = loginHandler            ← 检测到 /login 重定向自动填表恢复
  │     ├── AgentLoop.run(model, task, tools, ...)       ← 在隔离环境内运行循环
  └── [finally] browser.close()                          ← 无论成功还是 401 异常，100% 自动回收！
```

### 零依赖内置本地靶场 `LocalHnServer`
本项目利用 JDK 21 内置的 `com.sun.net.httpserver.HttpServer` 搭建了一个高保真本地 Hacker News 模拟站点：
- 默认启动在随机本地端口（`http://127.0.0.1:<port>`），免外网、免代理、免注册账号！
- 精确复现了真实 HN 的 DOM 选择器与 302 登录跳转流程，运行 `./gradlew runAgent` 即可直接看真实 Chromium 浏览器自动完成登录恢复与点赞。

---

## 3. 课后动手扩展题

1. 在 `LocalHnServer` 中新增第 4 篇文章，并在 `Lesson09BrowserEnvironmentHarnessTest` 中验证首页 HTML 包含它。
2. 思考：如果把密码直接写进 System Prompt 让模型自己去填登录框，为什么比用 Harness 的 `afterToolResult` 自动登录扩展要危险得多？（提示：凭据绝不应暴露给外部 LLM！）

---

**下一课预告（`spring-ai/v10`）**：现在我们有了环境、护栏、自动登录，但还缺最后一块生死攸关的拼图——如果模型**根本没调任何工具**，直接撒谎说“我已经点赞成功了”，护栏不会触发，浏览器也正常关闭了。下一课用 **语义校验 `Verify` + 诊断反馈自愈重试** 彻底堵住这个漏洞！
