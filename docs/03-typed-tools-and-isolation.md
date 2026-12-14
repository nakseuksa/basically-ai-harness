# 第 03 课：工具工程（上）—— 强类型声明式工具与白名单隔离

> **对应阶段 Tag**：`lc4j/v03`
> **查看本阶增量**：`git diff lc4j/v02 lc4j/v03 -- src/main/`
> **运行本课单测**：`./gradlew test --tests "com.harness.Lesson03TypedToolsAndIsolationTest"`

---

## 1. 上一步的痛点

`lc4j/v02` 的 `AgentSession` 只能纯聊天。一旦我们给模型装上“双手（Tools）”，初级程序员最容易踩三大坑：
1. **所有参数都写成 `String`**：比如把温度单位写成 `String unit`，模型一会儿传 `"C"`、一会儿传 `"celsius"`、一会儿传 `"摄氏度"`，代码里写满脆弱的 `if/else`。
2. **一股脑注册几十个无关工具**：把不需要的工具也放进会话，不仅白白消耗 Token，还会诱发模型误调危险工具。
3. **只靠猜字段名去查库**：没给模型提供 Schema 自发现能力，模型只能靠幻觉瞎猜表列名。

---

## 2. 本阶核心原理：最简 ReAct 工具循环与防呆（Pokayoke）设计

在 `AgentSession.prompt()` 中，我们只多写了一个清晰的 `while (true)` 循环，就让纯对话会话升级为了真正的智能体循环：

```
UserMessage ──► model.chat(messages + toolSpecifications)
                      │
                      ├── 无 toolExecutionRequests ──► 输出最终回答，break!
                      │
                      └── 有 toolExecutionRequests ──► 查找白名单 ToolDefinition
                                                          └─► 执行 Java 方法
                                                                └─► ToolExecutionResultMessage 追加到 history
                                                                      └─► 回到循环顶部继续请求模型
```

### 4 种必学工具范式（见 `ToolShowcase.java`）

| 范式 | 示例类 | 工程价值 |
|---|---|---|
| **零参数探测** | `PingTool` | 验证白名单隔离：模型只能看到 `tools(...)` 中显式注册的 `ToolSpecification` |
| **枚举防呆（Pokayoke）** | `WeatherLookupTool` | 用 Java `enum TemperatureUnit` 在 JSON Schema 层直接把合法值锁死为 `["CELSIUS","FAHRENHEIT"]` |
| **嵌套结构化 DTO** | `OrderSearchTool` | 直接用 Java 21 `record OrderFilter(CustomerTier, List<String>, Double)` 表达复杂查询条件，告别手拼 JSON |
| **Schema 自发现** | `OrderDatabaseTool` | 配对提供 `describe_order_schema` 与 `query_orders_by_column`，输入非法列名时返回可用字段清单引导模型修正 |

---

## 3. 初学者常见踩坑

1. **忘了在 `build.gradle.kts` 开启 `-parameters` 编译选项**：Java 默认编译会擦除方法参数名（变成 `arg0`、`arg1`），会导致 LangChain4j 生成的 JSON Schema 字段名可读性极差。本项目已在 `build.gradle.kts` 中配置 `options.compilerArgs.add("-parameters")`。
2. **工具描述写得太含糊**：`@Tool` 和 `@P` 的文字就是写给大模型看的“API 文档”。把边界条件（如“必须先查 schema”、“单位只能选 CELSIUS/FAHRENHEIT”）写清楚，比在 System Prompt 里反复强调更有效。

---

## 4. 课后动手扩展题

1. 在 `OrderSearchTool` 的 `OrderFilter` 中新增一个 `String status` 可选过滤字段，并新增测试用例筛选 `PAID` 状态的订单。
2. 尝试给 `OrderDatabaseTool` 传入一个不存在的列名（如 `"price"`），在测试中验证工具返回的提示信息如何引导模型下一步改用正确列名。

---

**下一课预告（`lc4j/v04`）**：如果工具不是写死在代码里的 `@Tool` 注解，而是运行期从外部插件或配置动态加载的怎么办？模型一轮同时要求调用 3 个工具怎么办？工具里抛出未捕获异常导致整个 Java 进程崩溃怎么办？第 04 课一次解决！
