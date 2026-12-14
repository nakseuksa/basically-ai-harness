# 第 01 课：统一模型接口与 Eval Harness（幻觉陷阱评测）

> **对应阶段 Tag**：`lc4j/v01`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson01ModelAndEvalTest"`

---

## 1. 为什么先学 Eval Harness，而不是直接写 Agent？

初级程序员刚接触 AI 开发时，最常见的误区是：**一上来就写一段 Prompt，手动聊两句觉得“好像还行”，改一点代码又不知道把别的地方改坏了没有。**

在 AI 工程里，“Harness”其实有两个历史含义，这一课先建立第一个地基——**Eval Harness（评测框架）**：

```
Dataset（固定题库 + 已知幻觉陷阱）
   └─► Model（统一 ChatModel 接口，可随时切换厂商或离线替身）
         └─► Scorer（确定性评分器，含格式/数字词归一化）
               └─► EvalRunner（统计通过率、踩坑率、平均延迟）
```

同时我们在这里引入贯穿整个 12 阶课程的最强学习武器：**`FauxChatModel`（离线确定性模型替身）**。只要核心代码面向 LangChain4j 的 `ChatModel` 接口编程而不是写死某个厂商 SDK，我们在本地就能 **零 API Key、零网络、100% 可复现** 地测试每一次架构演进。

---

## 2. 本阶核心代码导读

| 文件 | 职责 | 初学者重点关注 |
|---|---|---|
| `src/main/java/com/harness/agent/ModelFactory.java` | 统一 OpenAI 协议兼容端点工厂 | 看 `resolveEndpoint()` 如何同时兼容 DeepSeek、通义千问、本地 Ollama（免 Key）与 OpenRouter |
| `src/main/java/com/harness/eval/Dataset.java` | 8 道反直觉幻觉陷阱题 | 每道题都带有 `expected`（正确答案）与 `trap`（弱模型常编造的“显而易见错误答案”） |
| `src/main/java/com/harness/eval/Scorers.java` | 确定性打分函数 | 为什么不能直接 `actual.equals(expected)`？因为模型可能回答 `"Three"` 而标准答案是 `"3"` |
| `src/main/java/com/harness/eval/EvalRunner.java` | 评测执行引擎 | 遍历用例记录耗时、`score` 与 `fellForTrap` |
| `src/main/java/com/harness/eval/EvalMain.java` | 多模型并发对比入口 | 用 Java 21 `Executors.newVirtualThreadPerTaskExecutor()` 并发评测多个模型 |
| `src/test/java/com/harness/support/FauxChatModel.java` | 离线测试替身 | 队列式编排回复，并记录每一次收到的 `ChatRequest` 供测试断言 |

---

## 3. 初学者常见踩坑

1. **直接把模型 HTTP 客户端写死在业务类里**：一旦写死，后续根本无法写自动化单测，也无法低成本对比不同模型。务必只依赖 `ChatModel` 接口。
2. **评测只看“有没有答对”，不看“是否踩了经典陷阱”**：`trapCount` 能迅速暴露模型是在瞎猜（例如把巴西首都说成里约热内卢）还是在格式上略有偏差。

---

## 4. 课后动手扩展题

1. 在 `Dataset.CASES` 中新增 2 道你工作领域的常识陷阱题，并更新 `Lesson01ModelAndEvalTest` 跑通测试。
2. 为 `Scorers` 新增一个 `chineseNumberNormalize` 扩展，让中文数字 `"三"` 也能匹配预期答案 `"3"`。

---

**下一课预告（`lc4j/v02`）**：单次调用每次都是“失忆”的，下一阶我们将用最少的代码构建第一个有状态的 `AgentSession`，解决多轮对话记忆与资源释放问题。
