import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BrowserDevice,
  createBrowserTools,
  createWorkspaceTools,
  ManagedDevice,
  ResourceTable,
  WorkspaceDevice,
  type BrowserBackend,
} from "../drivers/index.js";
import { MemoryFs } from "../fs/index.js";
import { isKernelError } from "../lib/index.js";

class DelayedTestDevice extends ManagedDevice {
  opened = false;
  closed = false;
  closeOrder?: string[];

  constructor(name: string, closeOrder?: string[]) {
    super(name, "test");
    this.closeOrder = closeOrder;
  }

  protected onOpen(): void {
    this.opened = true;
  }

  protected onClose(): void {
    this.closed = true;
    this.closeOrder?.push(this.name);
  }

  runWithDelay(delayMs: number): Promise<string> {
    return this.withActive(
      () =>
        new Promise<string>((resolve) =>
          setTimeout(() => resolve(`ok:${this.name}`), delayMs)
        )
    );
  }
}

describe("drivers/: ManagedDevice Active Revocation, ResourceTable, Browser & Workspace Drivers", () => {
  it("ManagedDevice revokes new operations with -ENODEV immediately while draining in-flight ops", async () => {
    const dev = new DelayedTestDevice("dev-1");
    await assert.rejects(
      () => dev.runWithDelay(1),
      (err) => isKernelError(err, "ENODEV")
    );

    await dev.open();
    const inFlight = dev.runWithDelay(25);
    assert.equal(dev.activeOps, 1);

    const closing = dev.close();
    assert.equal(dev.state, "revoking");

    // New operation during revocation is rejected immediately with -ENODEV
    await assert.rejects(
      () => dev.runWithDelay(1),
      (err) => isKernelError(err, "ENODEV")
    );

    assert.equal(await inFlight, "ok:dev-1");
    await closing;
    assert.equal(dev.state, "closed");
    assert.equal(dev.closed, true);

    // Idempotent close
    await dev.close();
  });

  it("ResourceTable closes owned devices in LIFO order and never closes borrowed devices", async () => {
    const closeOrder: string[] = [];
    const devA = new DelayedTestDevice("A", closeOrder);
    const devB = new DelayedTestDevice("B", closeOrder);
    await devA.open();
    await devB.open();

    const parent = new ResourceTable();
    parent.mount("a", devA, "owned");
    parent.mount("b", devB, "owned");

    const child = new ResourceTable();
    child.borrowFrom(parent, ["a"]);
    assert.equal(child.has("a"), true);
    assert.equal(child.has("b"), false);

    // Child exiting does NOT close borrowed devA
    await child.releaseAll();
    assert.equal(devA.isOpen, true);
    assert.deepEqual(closeOrder, []);

    // Parent exiting closes B then A (LIFO)
    await parent.releaseAll();
    assert.deepEqual(closeOrder, ["B", "A"]);
  });

  it("WorkspaceDevice wraps MemoryFs/LocalSandboxFs with read-only views and capability-tagged tools", async () => {
    const mem = new MemoryFs({ "src/app.ts": "export const x = 1;\n" });
    const ws = new WorkspaceDevice(mem);
    await ws.open();

    const tools = createWorkspaceTools(ws);
    assert.deepEqual(
      tools.map((t) => [t.name, t.requiredCapabilities]),
      [
        ["list_files", ["fs:read"]],
        ["grep_search", ["fs:read"]],
        ["read_file", ["fs:read"]],
        ["replace_in_file", ["fs:write"]],
      ]
    );

    const ro = await ws.createReadOnlyView();
    assert.equal(await ro.readFile("src/app.ts", 1, 1), "1: export const x = 1;");
    await assert.rejects(
      () => ro.replaceInFile("src/app.ts", "1", "2"),
      (err) => isKernelError(err, "EROFS")
    );
    await ro.close();
    await ws.close();

    await assert.rejects(
      () => ws.listFiles(),
      (err) => isKernelError(err, "ENODEV")
    );
  });

  it("BrowserDevice enforces open/close revocation and exposes pure domain-agnostic browser tools", async () => {
    let url = "about:blank";
    let closed = false;
    const mockBackend: BrowserBackend = {
      open: async () => {},
      navigate: async (u) => {
        url = u;
        return `Navigated to ${u}`;
      },
      getUrl: async () => url,
      getText: async () => "page text",
      fill: async (s) => `Filled "${s}"`,
      click: async (s) => `Clicked "${s}" — now at ${url}`,
      hasClass: async (s, c) => `"${s}" has class "${c}"`,
      evaluate: async <T,>(fn: () => T) => fn(),
      close: async () => {
        closed = true;
      },
    };

    const browser = new BrowserDevice(mockBackend);
    await browser.open();
    const tools = createBrowserTools(browser);
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        "browser_navigate",
        "browser_url",
        "browser_get_text",
        "browser_fill",
        "browser_click",
        "browser_has_class",
      ]
    );

    assert.equal(await browser.navigate("https://example.com"), "Navigated to https://example.com");
    assert.equal(await browser.getUrl(), "https://example.com");
    await browser.close();
    assert.equal(closed, true);

    await assert.rejects(
      () => browser.getUrl(),
      (err) => isKernelError(err, "ENODEV")
    );
  });
});
