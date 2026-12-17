import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import {
  createWorkspaceTools,
  ResourceTable,
  WorkspaceDevice,
} from "../drivers/index.js";
import { MemoryFs } from "../fs/index.js";
import { bootKernel, type KernelModule } from "../init/index.js";
import { isKernelError } from "../lib/index.js";
import { createPatternRedactorPolicy } from "../security/index.js";

describe("init/: Staged bootKernel, ModuleManager Dependency Checks & PID 1 Supervisor", () => {
  it("ModuleManager validates dependencies, blocks unloading required modules, and unloads in LIFO order", async () => {
    const lifecycle: string[] = [];
    const baseMod: KernelModule = {
      name: "mod-base",
      init: (ctx) => {
        lifecycle.push("init:base");
        ctx.addSecurityPolicy(
          createPatternRedactorPolicy(/SECRET_\d+/g, "[MASKED]", "base-mask")
        );
      },
      exit: () => {
        lifecycle.push("exit:base");
      },
    };
    const depMod: KernelModule = {
      name: "mod-child",
      depends: ["mod-base"],
      init: () => {
        lifecycle.push("init:child");
      },
      exit: () => {
        lifecycle.push("exit:child");
      },
    };

    const kernel = await bootKernel({
      topology: { includeBuiltinProviders: false },
    });

    // Missing dependency rejected
    await assert.rejects(
      () => kernel.loadModule(depMod),
      (err) => isKernelError(err, "ENOENT")
    );

    await kernel.loadModule(baseMod);
    await kernel.loadModule(depMod);
    assert.deepEqual(kernel.modules.list(), ["mod-base", "mod-child"]);
    assert.equal(kernel.getSecurityPolicies().length, 1);

    // Reverse dependency blocks unloading mod-base while mod-child is loaded
    await assert.rejects(
      () => kernel.unloadModule("mod-base"),
      (err) => isKernelError(err, "EBUSY")
    );

    await kernel.shutdown();
    assert.deepEqual(lifecycle, [
      "init:base",
      "init:child",
      "exit:child",
      "exit:base",
    ]);
    assert.equal(kernel.getSecurityPolicies().length, 0);
    assert.deepEqual(kernel.modules.list(), []);
  });

  it("runSupervised reuses runtime, persists jobResources across retries, injects feedback+trace, and closes on exit", async () => {
    const um = createUmProviderArch({ providerId: "um-supervisor" });
    const kernel = await bootKernel({
      topology: { includeBuiltinProviders: false, providers: [um.arch] },
    });

    const mem = new MemoryFs({
      "src/pricing.ts": "export const applyVip = (p: number) => p * 1.10;\n",
    });
    const ws = new WorkspaceDevice(mem);
    await ws.open();
    const jobResources = new ResourceTable();
    jobResources.mount("workspace", ws, "owned");

    let secondAttemptPrompt = "";
    um.faux.setResponses([
      // Attempt 1: wrong fix (0.95 instead of 0.90)
      fauxAssistantMessage([
        fauxToolCall("replace_in_file", {
          path: "src/pricing.ts",
          oldText: "p * 1.10",
          newText: "p * 0.95",
        }),
      ]),
      fauxAssistantMessage("Updated to 0.95."),
      // Attempt 2: receives diagnostic feedback + attempt 1 trace summary
      (ctx) => {
        const firstUser = ctx.messages.find((m) => m.role === "user");
        secondAttemptPrompt = firstUser
          ? typeof firstUser.content === "string"
            ? firstUser.content
            : contentText(firstUser.content)
          : "";
        return fauxAssistantMessage([
          fauxToolCall("replace_in_file", {
            path: "src/pricing.ts",
            oldText: "p * 0.95",
            newText: "p * 0.90",
          }),
        ]);
      },
      fauxAssistantMessage("Fixed to 0.90."),
    ]);

    const result = await kernel.runSupervised({
      model: um.getModel(),
      prompt: "Fix VIP discount to p * 0.90",
      maxAttempts: 2,
      jobResources,
      setupAttempt: () => ({
        tools: createWorkspaceTools(ws),
      }),
      verify: async () => {
        const content = await ws.readFile("src/pricing.ts");
        return content.includes("p * 0.90")
          ? { passed: true, reason: "Verified p * 0.90" }
          : { passed: false, reason: "Expected 'p * 0.90' in src/pricing.ts" };
      },
    });

    assert.equal(result.attempts, 2);
    assert.equal(result.verification?.passed, true);
    assert.ok(secondAttemptPrompt.includes("[Harness Verification Feedback from Attempt 1]"));
    assert.ok(secondAttemptPrompt.includes("Expected 'p * 0.90'"));
    assert.ok(secondAttemptPrompt.includes("replace_in_file"));
    // Job-scoped workspace device closed automatically after final verify
    assert.equal(ws.state, "closed");
    assert.ok((await mem.readFile("src/pricing.ts")).includes("p * 0.90"));
  });
});
