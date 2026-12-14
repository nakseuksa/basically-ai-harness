import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createModelRuntime } from "../agent/2-model.js";
import { runCodingHarness } from "../coding/coding-harness.js";
import { WorkspaceEnvironment } from "../coding/workspace-env.js";

describe("Lesson 11: Pi SDK 本地代码沙箱 Coding Harness", () => {
  it("11.1 沙箱安全边界：阻断 ../ 路径穿越并拒绝模糊多处替换", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-ws-sec-"));
    try {
      await fs.mkdir(path.join(tmp, "src"), { recursive: true });
      await fs.writeFile(path.join(tmp, "src/app.ts"), "const a = 1;\nconst b = 1;\n", "utf8");

      const env = new WorkspaceEnvironment(tmp);
      await assert.rejects(() => env.readFile("../../etc/passwd"), /Security violation/);
      await assert.rejects(() => env.replaceInFile("src/app.ts", "= 1;", "= 2;"), /multiple locations/);

      const ok = await env.replaceInFile("src/app.ts", "const b = 1;", "const b = 2;");
      assert.ok(ok.includes("1 replacement applied"));
      assert.equal(await env.readFile("src/app.ts", 1, 2), "1: const a = 1;\n2: const b = 2;");
      env.close();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("11.2 端到端自动修 Bug 闭环：第 1 次修错被 Verify 捕获 -> 带诊断反馈第 2 次精确修复", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-ws-fix-"));
    try {
      const pricingPath = path.join(tmp, "src/pricing.ts");
      await fs.mkdir(path.dirname(pricingPath), { recursive: true });
      await fs.writeFile(
        pricingPath,
        "export function applyVipDiscount(price: number) {\n  return price * 1.10;\n}\n",
        "utf8"
      );

      const modelRuntime = await createModelRuntime();
      const faux = fauxProvider({ provider: "lesson-11-coding" });
      modelRuntime.registerNativeProvider(faux.provider);

      let retryPrompt = "";
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("list_files", {})]),
        fauxAssistantMessage([fauxToolCall("grep_search", { pattern: "applyVipDiscount" })]),
        fauxAssistantMessage([fauxToolCall("read_file", { path: "src/pricing.ts" })]),
        fauxAssistantMessage([
          fauxToolCall("replace_in_file", {
            path: "src/pricing.ts",
            oldText: "return price * 1.10;",
            newText: "return price * 0.95;",
          }),
        ]),
        fauxAssistantMessage("已将折扣修改为 0.95。"),
        (ctx) => {
          const firstUser = ctx.messages.find((m) => m.role === "user");
          retryPrompt = firstUser
            ? typeof firstUser.content === "string"
              ? firstUser.content
              : contentText(firstUser.content)
            : "";
          return fauxAssistantMessage([
            fauxToolCall("replace_in_file", {
              path: "src/pricing.ts",
              oldText: "return price * 0.95;",
              newText: "return price * 0.90;",
            }),
          ]);
        },
        fauxAssistantMessage("已根据校验反馈修正为 0.90。"),
      ]);

      const result = await runCodingHarness({
        workspaceRoot: tmp,
        task: "修复 VIP 九折计算错误（应为 price * 0.90）",
        model: faux.getModel(),
        modelRuntime,
        maxAttempts: 2,
        verify: async (env) => {
          const code = await env.readFile("src/pricing.ts");
          return code.includes("price * 0.90")
            ? { passed: true, reason: "src/pricing.ts verified" }
            : { passed: false, reason: "Expected 'price * 0.90' in src/pricing.ts" };
        },
      });

      assert.equal(result.attempts, 2);
      assert.ok(retryPrompt.includes("Expected 'price * 0.90'"));
      assert.equal(result.verification?.passed, true);
      assert.ok((await fs.readFile(pricingPath, "utf8")).includes("return price * 0.90;"));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("11.3 审计回归：拦截 symlink 逃逸（AUD-003）、放行 ..foo（AUD-033）、拒判重叠替换（AUD-019）与跳过二进制/.git（AUD-020）", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pi-ws-audit-"));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "pi-ws-outside-"));
    try {
      const secretPath = path.join(outside, "secret.txt");
      await fs.writeFile(secretPath, "TOP_SECRET_TOKEN", "utf8");

      // 在工作区内创建一个指向工作区外部的符号链接
      await fs.symlink(secretPath, path.join(tmp, "escape-link.txt"));
      // 合法以 ".." 开头的文件名（AUD-033）
      await fs.writeFile(path.join(tmp, "..foo"), "hello-dotdot-file\n", "utf8");
      // 用于测试重叠匹配的文件（AUD-019）
      await fs.writeFile(path.join(tmp, "overlap.txt"), "aaa", "utf8");
      // 应被忽略的 .git 目录与含 NUL 字节的二进制文件（AUD-020）
      await fs.mkdir(path.join(tmp, ".git"), { recursive: true });
      await fs.writeFile(path.join(tmp, ".git", "config"), "needle_in_git", "utf8");
      await fs.writeFile(
        path.join(tmp, "blob.bin"),
        Buffer.from([0x00, 0x01, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65])
      );
      await fs.writeFile(path.join(tmp, "ok.txt"), "needle_in_text\n", "utf8");

      const env = new WorkspaceEnvironment(tmp);
      // AUD-003: symlink 读写均必须阻断
      await assert.rejects(() => env.readFile("escape-link.txt"), /Security violation/);
      await assert.rejects(
        () => env.replaceInFile("escape-link.txt", "TOP", "HACKED"),
        /Security violation/
      );

      // AUD-033: 合法文件名 "..foo" 必须放行
      assert.equal(await env.readFile("..foo", 1, 1), "1: hello-dotdot-file");

      // AUD-019: "aaa" 替换 "aa" 存在 2 处重叠匹配，必须拒绝
      await assert.rejects(() => env.replaceInFile("overlap.txt", "aa", "b"), /multiple locations/);

      // AUD-020: listFiles 与 grepSearch 跳过 .git、symlink、二进制文件；非法正则给出友好提示
      const files = await env.listFiles();
      assert.ok(!files.includes(".git"));
      assert.ok(!files.includes("escape-link.txt"));
      assert.ok(files.includes("ok.txt"));

      const grep = await env.grepSearch("needle");
      assert.ok(grep.includes("ok.txt:1: needle_in_text"));
      assert.ok(!grep.includes(".git"));
      assert.ok(!grep.includes("blob.bin"));

      await assert.rejects(() => env.grepSearch("[unclosed"), /Invalid regex pattern/);
      env.close();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});
