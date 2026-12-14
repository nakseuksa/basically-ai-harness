# 第 06 课（Spring AI 2.0）：`ToolInterceptor` 权限门禁与链式脱敏管线

> **对应阶段 Tag**：`spring-ai/v06`
> **查看本阶增量**：`git diff spring-ai/v05 spring-ai/v06 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson06ExtensionsLifecycleTest"`

---

## 1. 上一步的痛点

随着工具越来越多，横切关注点（权限审批、敏感信息脱敏、审计日志、自动登录恢复）如果散落在每个 `@Tool` 方法内部，很快就会变成一团无法维护的意大利面：
- 安全团队想禁掉所有 `DROP TABLE` / `DELETE`，难道要改 20 个数据库工具？
- 配置文件或接口返回值里夹带了 `sk-...` 密钥或手机号，怎么保证在送回大模型之前 100% 自动打码？

---

## 2. 本阶核心架构：装饰器切面 `ToolInterceptor`

```
ToolCallingAdvisor 调用工具
        │
        ▼
  ToolInterceptor.wrap(delegate, interceptors, eventSink)
        ├── 1. 发射 ToolExecutionStart
        ├── 2. 依次执行 interceptor.beforeToolCall(name, args)
        │        └── 任一返回 Decision.Block(reason) -> 立即拦截，绝不执行底层 delegate.call()！
        ├── 3. 执行底层 delegate.call()（自动解包 JSON 字符串 & 捕获异常转可读错误）
        ├── 4. 依次执行 interceptor.afterToolResult(name, args, result)（链式脱敏/截断）
        └── 5. 发射 ToolExecutionEnd（携带最终脱敏结果与 isError 状态）
```

### 跨栈差异导读（Spring AI 2.0 vs LangChain4j vs Pi SDK）
- **Spring AI 2.0**：模型调用层用 `CallAdvisor` 拦截，工具执行层用 `ToolInterceptor` 装饰 `ToolCallback`——两层职责分离，完美契合 Spring 生态。
- **LangChain4j / Pi SDK**：分别用统一的 `HarnessExtension` 和 `ExtensionFactory` 同时监听上下文与工具生命周期。
- **统一错误判定口径**：三分支均约定——工具抛异常或被权限门禁 `Block` 均记为 `isError = true`（计入后续第 08 课连错熔断器），而工具正常返回的普通文本（即便以 `"Error:"` 开头）不会误判为失败。

---

## 3. 常见坑

1. **脱敏拦截器注册在截断之后**：应把用户脱敏拦截器放在 `truncateToolOutputInterceptor` 之前，确保先打码再截断，绝不让半截明文密钥漏出。
2. **拦截器顺序敏感**：`beforeToolCall` 遇 `Block` 即短路退出；`afterToolResult` 按列表顺序串联前一个拦截器的输出作为下一个的输入。

---

## 4. 课后动手扩展题

1. 编写一个 `auditLoggerInterceptor`，把每次工具调用的名称、耗时（ms）和是否被拦截记录到内存列表并编写单元测试断言。
2. 思考：为什么不能靠在 System Prompt 里写“请你绝对不要执行 DROP TABLE”替代 `beforeToolCall` 的确定性门禁？

---

**下一课预告（`spring-ai/v07`）**：有了 `CallAdvisor` 和 `ToolInterceptor` 双切面后，第 07 课我们将在这两层直接组装出完整的**深度上下文工程**（防孤儿裁剪 + 头尾截断 + 摘要压缩）！
