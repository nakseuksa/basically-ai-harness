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

  it("BrowserDevice enforces default navigation URL policy (blocks file:/SSRF/loopback) and honors allowedOrigins (F-02)", async () => {
    const visited: string[] = [];
    const makeMockBackend = (): BrowserBackend => ({
      open: async () => {},
      navigate: async (u) => {
        visited.push(u);
        return `Navigated to ${u}`;
      },
      getUrl: async () => visited[visited.length - 1] ?? "about:blank",
      getText: async () => "",
      fill: async () => "",
      click: async () => "",
      hasClass: async () => "",
      evaluate: async <T,>(fn: () => T) => fn(),
      close: async () => {},
    });

    const defaultBrowser = new BrowserDevice(makeMockBackend());
    await defaultBrowser.open();

    const blockedUrls = [
      "file:///etc/passwd",
      "chrome://settings",
      "javascript:alert(1)",
      "data:text/html,<h1>hi</h1>",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/admin",
      "http://192.168.1.1/",
      "http://127.0.0.1:8080/",
      "http://localhost:3000/login",
      "http://[::1]:8080/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:169.254.169.254]/",
      "http://metadata.google.internal/computeMetadata/v1/",
    ];

    for (const url of blockedUrls) {
      await assert.rejects(
        () => defaultBrowser.navigate(url),
        (err) => isKernelError(err, "EACCES"),
        `Expected browser navigation to block: ${url}`
      );
    }
    assert.deepEqual(visited, []);

    await defaultBrowser.navigate("https://example.com/docs");
    assert.deepEqual(visited, ["https://example.com/docs"]);
    await defaultBrowser.close();

    // Explicit allowedOrigins pins a specific local server origin
    const localBrowser = new BrowserDevice(makeMockBackend(), "local-browser", {
      allowedOrigins: ["http://127.0.0.1:43210"],
    });
    await localBrowser.open();
    await localBrowser.navigate("http://127.0.0.1:43210/news");
    await assert.rejects(
      () => localBrowser.navigate("http://127.0.0.1:9999/login"),
      (err) => isKernelError(err, "EACCES")
    );
    await assert.rejects(
      () => localBrowser.navigate("https://example.com/"),
      (err) => isKernelError(err, "EACCES")
    );
    await localBrowser.close();
  });

  it("ManagedDevice prevents close-during-open resurrection, deduplicates concurrent open, and recovers after failed open (F-07)", async () => {
    let releaseOpen!: () => void;
    let openCalls = 0;
    let closeCalls = 0;

    class SlowOpenDevice extends ManagedDevice {
      constructor() {
        super("slow-dev", "test");
      }
      protected async onOpen() {
        openCalls += 1;
        await new Promise<void>((r) => {
          releaseOpen = r;
        });
      }
      protected onClose() {
        closeCalls += 1;
      }
      ping() {
        return this.withActive(() => "pong");
      }
    }

    // 1. close() while open() is in flight must not resurrect the device
    const d1 = new SlowOpenDevice();
    const openP = d1.open();
    assert.equal(d1.state, "opening");
    const closeP = d1.close();
    assert.equal(d1.state, "revoking");
    releaseOpen();

    await closeP;
    await assert.rejects(
      () => openP,
      (err) => isKernelError(err, "ENODEV")
    );
    assert.equal(d1.state, "closed");
    assert.equal(openCalls, 1);
    assert.equal(closeCalls, 1);
    await assert.rejects(
      () => d1.ping(),
      (err) => isKernelError(err, "ENODEV")
    );

    // 2. Concurrent open() calls deduplicate onOpen()
    openCalls = 0;
    closeCalls = 0;
    const d2 = new SlowOpenDevice();
    const pA = d2.open();
    const pB = d2.open();
    releaseOpen();
    await Promise.all([pA, pB]);
    assert.equal(openCalls, 1);
    assert.equal(d2.state, "open");
    await d2.close();
    assert.equal(closeCalls, 1);

    // 3. Failed open() resets cleanly to "created" and allows retry
    let shouldFail = true;
    class FlakyDevice extends ManagedDevice {
      closed = false;
      constructor() {
        super("flaky", "test");
      }
      protected onOpen() {
        if (shouldFail) throw new Error("launch failed");
      }
      protected onClose() {
        this.closed = true;
      }
    }
    const d3 = new FlakyDevice();
    await assert.rejects(() => d3.open(), /launch failed/);
    assert.equal(d3.state, "created");
    shouldFail = false;
    await d3.open();
    assert.equal(d3.state, "open");
    await d3.close();
    assert.equal(d3.closed, true);
  });

  it("ResourceTable blocks silent remount/borrow overwrites, prevents closing borrowed handles, and cascades WorkspaceDevice read-only view revocation (F-15)", async () => {
    const devA = new DelayedTestDevice("A");
    const devB = new DelayedTestDevice("B");
    await devA.open();
    await devB.open();

    const parent = new ResourceTable();
    parent.mount("slot", devA, "owned");

    // Duplicate mount throws EBUSY instead of silently dropping devA
    assert.throws(
      () => parent.mount("slot", devB, "owned"),
      (err) => isKernelError(err, "EBUSY")
    );

    const child = new ResourceTable();
    child.borrowFrom(parent, ["slot"]);
    const borrowed = child.get<DelayedTestDevice>("slot")!;

    // Child cannot close parent's borrowed device
    await assert.rejects(
      () => borrowed.close(),
      (err) => isKernelError(err, "EPERM")
    );
    assert.equal(devA.isOpen, true);

    // Child owning a same-named slot rejects borrowFrom collision
    const child2 = new ResourceTable();
    child2.mount("slot", devB, "owned");
    assert.throws(
      () => child2.borrowFrom(parent, ["slot"]),
      (err) => isKernelError(err, "EBUSY")
    );

    await parent.releaseAll();
    await child2.releaseAll();

    // WorkspaceDevice closing cascades revocation to its createReadOnlyView()
    const ws = new WorkspaceDevice(new MemoryFs({ "a.txt": "hello\n" }));
    await ws.open();
    const ro = await ws.createReadOnlyView();
    assert.equal(await ro.readFile("a.txt", 1, 1), "1: hello");

    await ws.close();
    assert.equal(ro.state, "closed");
    await assert.rejects(
      () => ro.readFile("a.txt"),
      (err) => isKernelError(err, "ENODEV")
    );
    await assert.rejects(
      () => ws.createReadOnlyView(),
      (err) => isKernelError(err, "ENODEV")
    );
  });
});
