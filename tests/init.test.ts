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
  ManagedDevice,
  ResourceTable,
  WorkspaceDevice,
} from "../drivers/index.js";
import { MemoryFs } from "../fs/index.js";
import { bootKernel, runSupervised, type KernelModule } from "../init/index.js";
import { isKernelError } from "../lib/index.js";
import { createPatternRedactorPolicy } from "../security/index.js";
import { setupTopology } from "../topology/index.js";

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

  it("unloads module security policies by object identity (preserving default redactors) and rolls back failed/concurrent loads (F-06)", async () => {
    const defaultRedactor = createPatternRedactorPolicy(/sk-\w+/g, "[KEY]");
    const pluginRedactor = createPatternRedactorPolicy(/SECRET/g, "[SECRET]");
    assert.equal(defaultRedactor.name, "pattern-redactor");
    assert.equal(pluginRedactor.name, "pattern-redactor");

    const kernel = await bootKernel({
      topology: { includeBuiltinProviders: false },
      defaultSecurityPolicies: [defaultRedactor],
    });

    await kernel.loadModule({
      name: "plugin-same-name",
      init(ctx) {
        ctx.addSecurityPolicy(pluginRedactor);
      },
    });
    assert.equal(kernel.getSecurityPolicies().length, 2);

    await kernel.unloadModule("plugin-same-name");
    assert.deepEqual(kernel.getSecurityPolicies(), [defaultRedactor]);

    // Failed init rolls back any partially added policy
    await assert.rejects(
      () =>
        kernel.loadModule({
          name: "broken-mod",
          init(ctx) {
            ctx.addSecurityPolicy(
              createPatternRedactorPolicy(/LEAK/g, "[LEAK]", "partial-policy")
            );
            throw new Error("init exploded");
          },
        }),
      /init exploded/
    );
    assert.equal(kernel.modules.has("broken-mod"), false);
    assert.deepEqual(kernel.getSecurityPolicies(), [defaultRedactor]);

    // Concurrent duplicate load rejects with EBUSY
    let releaseInit!: () => void;
    const slowMod: KernelModule = {
      name: "slow-mod",
      async init() {
        await new Promise<void>((r) => {
          releaseInit = r;
        });
      },
    };
    const p1 = kernel.loadModule(slowMod);
    await assert.rejects(
      () => kernel.loadModule(slowMod),
      (err) => isKernelError(err, "EBUSY")
    );
    releaseInit();
    await p1;
    assert.deepEqual(kernel.modules.list(), ["slow-mod"]);
    await kernel.shutdown();
  });

  it("runSupervised closes attempt-owned devices on resolve/verify failure, keeps them open during verify, and validates maxAttempts (F-08, F-12)", async () => {
    const um = createUmProviderArch({ providerId: "um-sup-cleanup" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    class TrackedDevice extends ManagedDevice {
      opened = false;
      closed = false;
      constructor() {
        super("tracked", "browser");
      }
      protected onOpen() {
        this.opened = true;
      }
      protected onClose() {
        this.closed = true;
      }
    }

    // 1. Failure inside runtime.resolve() still closes attempt-owned device
    const dResolve = new TrackedDevice();
    await assert.rejects(
      () =>
        runSupervised({
          runtime,
          model: um.getModel(),
          prompt: "fail resolve",
          resolveOptions: { filter: { minContextWindow: 1e15 } },
          setupAttempt: async ({ task }) => {
            await dResolve.open();
            task.resources.mount("browser", dResolve, "owned");
            return { tools: [] };
          },
        }),
      (err) => isKernelError(err, "ENOENT")
    );
    assert.equal(dResolve.opened, true);
    assert.equal(dResolve.closed, true);
    assert.equal(dResolve.state, "closed");

    // 2. Attempt-owned device stays open during verify() for live inspection, then closes deterministically
    const dLive = new TrackedDevice();
    let deviceOpenDuringVerify = false;
    um.faux.setResponses([fauxAssistantMessage("done")]);
    const okRes = await runSupervised({
      runtime,
      model: um.getModel(),
      prompt: "live verify",
      setupAttempt: async ({ task }) => {
        await dLive.open();
        task.resources.mount("browser", dLive, "owned");
        return { tools: [], state: dLive };
      },
      verify: (_exec, dev) => {
        deviceOpenDuringVerify = Boolean(dev?.isOpen);
        return { passed: true, reason: "inspected live device" };
      },
    });
    assert.equal(okRes.verification?.passed, true);
    assert.equal(deviceOpenDuringVerify, true);
    assert.equal(dLive.state, "closed");

    // 3. Invalid maxAttempts rejected with EINVAL
    for (const badMax of [Number.NaN, 0, -1, 2.5, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () =>
          runSupervised({
            runtime,
            model: um.getModel(),
            prompt: "bad maxAttempts",
            maxAttempts: badMax,
            setupAttempt: () => ({ tools: [] }),
          }),
        (err) => isKernelError(err, "EINVAL")
      );
    }
  });
});
