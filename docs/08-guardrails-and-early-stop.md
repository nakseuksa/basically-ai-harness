# 第 08 课：确定性可组合护栏 `Guardrail` 与目标达成提前终止

> **对应阶段 Tag**：`lc4j/v08`
> **查看本阶增量**：`git diff lc4j/v07 lc4j/v08 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson08GuardrailsAndEarlyStopTest"`

---

## 1. 上一步的痛点

即便我们拥有了工具循环与上下文裁剪，一旦放到真实环境中，Agent 依然存在三大失控风险：
1. **死循环烧钱包**：模型反复调用查询工具不肯收尾，一夜之间消耗完 API 额度。
2. **对着故障下游无限撞墙**：下游服务 503 宕机时，模型不断重试报错，白白跑满 15 轮。
3. **画蛇添足**：关键副作用动作（例如点赞、创建工单）已经成功执行完毕，没必要再花钱让大模型多总结一轮。

---

## 2. 本阶核心设计

`Guardrail` 本质是一个纯函数接口 `GuardrailInput -> Result (Ok | Tripped)`，通过 `Guardrail.asExtension(...)` 无缝复用第 06 课的微内核扩展机制：
- `maxIterations(limit)`：防死循环步数上限
- `maxMessages(limit)`：防上下文爆炸上限
- `maxConsecutiveToolErrors(limit)`：连续工具报错熔断器（一旦某次工具成功，计数器自动归零）
- `stopWhen(...)` / `stopAfterUpvote(...)`：返回 `AbortKind.SUCCESS`，立刻优雅结束循环，节省多余一次大模型调用！

---

## 3. 课后动手扩展题

1. 使用 `Guardrail.combine` 写一个新护栏 `maxDuration(Duration limit)`，当整个 Agent 运行超过指定秒数时立刻熔断。
2. 思考一个极其重要的问题（第 10 课核心伏笔）：如果模型根本没调任何工具，第 1 轮就直接输出一句“我已经帮你完成任务了！”，上述所有护栏会触发吗？

---

**下一课预告（`lc4j/v09`）**：微内核底座已经全部完工！第三篇开始进入**真实环境托管**——我们将构建内置本地 Web 靶场（`LocalHnServer`）与 Playwright 浏览器 Harness，彻底理解“Harness 托管环境生命周期”的架构含义！
