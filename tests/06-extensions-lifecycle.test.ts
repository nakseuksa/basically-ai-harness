import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createModelRuntime } from "../agent/2-model.js";
import { runLoop } from "../agent/5-loop.js";
import {
  createPatternRedactorExtension,
  createReadOnlySqlGateExtension,
} from "../agent/extensions.js";

describe("Lesson 06: Pi SDK ExtensionFactory 生命周期拦截", () => {
  it("6.1 tool_call 权限门禁：拦截 DROP TABLE 且绝不执行底层工具函数", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-06-gate" });
    modelRuntime.registerNativeProvider(faux.provider);

    const executedSql: string[] = [];
    const sqlTool = defineTool({
      name: "run_sql",
      label: "Run SQL",
      description: "执行 SQL",
      parameters: Type.Object({ sql: Type.String() }),
      executionMode: "sequential",
      execute: async (_id, { sql }) => {
        executedSql.push(sql);
        return { content: [{ type: "text", text: `OK: ${sql}` }], details: {} };
      },
    });

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "DROP TABLE users" })]),
      fauxAssistantMessage([fauxToolCall("run_sql", { sql: "SELECT count(*) FROM users" })]),
      fauxAssistantMessage("已改用只读查询统计用户数。"),
    ]);

    const result = await runLoop(faux.getModel(), "检查用户表", [sqlTool], {
      modelRuntime,
      extensions: [createReadOnlySqlGateExtension()],
    });

    assert.deepEqual(executedSql, ["SELECT count(*) FROM users"]);
    assert.ok(result.trace[0]!.toolEvents[0]!.result.includes("策略拒绝"));
    assert.equal(result.answer, "已改用只读查询统计用户数。");
  });

  it("6.2 tool_result 链式脱敏：同时脱敏 API Key 与手机号，绝不泄漏给模型", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-06-redact" });
    modelRuntime.registerNativeProvider(faux.provider);

    const configTool = defineTool({
      name: "read_config",
      label: "Read Config",
      description: "读取配置",
      parameters: Type.Object({}),
      executionMode: "sequential",
      execute: async () => ({
        content: [
          {
            type: "text",
            text: "host=api.example.com api_key=sk-secret-999999 phone=13812345678",
          },
        ],
        details: {},
      }),
    });

    let seenByModel = "";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("read_config", {})]),
      (ctx) => {
        const tr = ctx.messages.find((m) => m.role === "toolResult");
        seenByModel = tr ? contentText(tr.content) : "";
        return fauxAssistantMessage("主机是 api.example.com。");
      },
    ]);

    await runLoop(faux.getModel(), "读取配置", [configTool], {
      modelRuntime,
      extensions: [
        createPatternRedactorExtension(/sk-[a-zA-Z0-9-]+/g, "[API_KEY_REDACTED]"),
        createPatternRedactorExtension(/1[3-9]\d{9}/g, "[PHONE_REDACTED]"),
      ],
    });

    assert.ok(!seenByModel.includes("sk-secret-999999"));
    assert.ok(!seenByModel.includes("13812345678"));
    assert.ok(seenByModel.includes("[API_KEY_REDACTED]"));
    assert.ok(seenByModel.includes("[PHONE_REDACTED]"));
  });
});
