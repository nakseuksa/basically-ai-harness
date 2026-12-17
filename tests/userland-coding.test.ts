import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import { setupTopology } from "../topology/index.js";
import { runCodingAgent } from "../userland/coding-agent/index.js";

describe("userland/coding-agent: Local Sandbox Bug-Fix & Feedback Retry Loop", () => {
  it("repairs bug across 2 supervised attempts with real disk sandbox persistence and auto-cleanup", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-coding-test-"));
    try {
      const pricingPath = path.join(tmp, "src/pricing.ts");
      await fs.mkdir(path.dirname(pricingPath), { recursive: true });
      await fs.writeFile(
        pricingPath,
        "export function applyVipDiscount(price: number) {\n  return price * 1.10;\n}\n",
        "utf8"
      );

      const um = createUmProviderArch({ providerId: "um-coding-agent" });
      const runtime = await setupTopology({
        includeBuiltinProviders: false,
        providers: [um.arch],
      });

      let retryPrompt = "";
      um.faux.setResponses([
        fauxAssistantMessage([fauxToolCall("list_files", {})]),
        fauxAssistantMessage([
          fauxToolCall("grep_search", { pattern: "applyVipDiscount" }),
        ]),
        fauxAssistantMessage([
          fauxToolCall("read_file", { path: "src/pricing.ts" }),
        ]),
        fauxAssistantMessage([
          fauxToolCall("replace_in_file", {
            path: "src/pricing.ts",
            oldText: "return price * 1.10;",
            newText: "return price * 0.95;",
          }),
        ]),
        fauxAssistantMessage("Updated to 0.95."),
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
        fauxAssistantMessage("Corrected to 0.90."),
      ]);

      const result = await runCodingAgent({
        workspaceRoot: tmp,
        task: "Fix VIP 10% discount bug so it returns price * 0.90",
        model: um.getModel(),
        runtime,
        maxAttempts: 2,
        verify: async (ws) => {
          const code = await ws.readFile("src/pricing.ts");
          return code.includes("price * 0.90")
            ? { passed: true, reason: "src/pricing.ts verified" }
            : { passed: false, reason: "Expected 'price * 0.90' in src/pricing.ts" };
        },
      });

      assert.equal(result.attempts, 2);
      assert.ok(retryPrompt.includes("Expected 'price * 0.90'"));
      assert.equal(result.verification?.passed, true);
      assert.ok(
        (await fs.readFile(pricingPath, "utf8")).includes("return price * 0.90;")
      );
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
