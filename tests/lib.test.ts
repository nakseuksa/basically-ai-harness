import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BoundedLruCache,
  containsToken,
  HOOK_PRIORITY,
  HookChain,
  isKernelError,
  KernelError,
  normalizeText,
  truncateHeadTail,
} from "../lib/index.js";

describe("lib/: Core Kernel Utilities & Priority HookChain", () => {
  it("KernelError & isKernelError distinguish error codes precisely", () => {
    const err = new KernelError("EACCES", "permission denied");
    assert.equal(isKernelError(err), true);
    assert.equal(isKernelError(err, "EACCES"), true);
    assert.equal(isKernelError(err, "ENOENT"), false);
    assert.equal(isKernelError(new Error("plain")), false);
  });

  it("HookChain runs strictly by ascending numeric priority regardless of registration order", async () => {
    const order: string[] = [];
    const chain = new HookChain<{ context: string[] }>();

    chain.register({
      point: "context",
      priority: HOOK_PRIORITY.AUDIT,
      name: "audit",
      handler: (msgs) => {
        order.push("audit");
        return { verdict: "modify", payload: [...msgs, "audit"] };
      },
    });
    chain.register({
      point: "context",
      priority: HOOK_PRIORITY.SECURITY,
      name: "security",
      handler: (msgs) => {
        order.push("security");
        return { verdict: "modify", payload: [...msgs, "security"] };
      },
    });
    chain.register({
      point: "context",
      priority: HOOK_PRIORITY.MM_COMPACT,
      name: "compact",
      handler: (msgs) => {
        order.push("compact");
        return { verdict: "modify", payload: [...msgs, "compact"] };
      },
    });
    chain.register({
      point: "context",
      priority: HOOK_PRIORITY.RLIMIT,
      name: "rlimit",
      handler: () => {
        order.push("rlimit");
      },
    });
    chain.register({
      point: "context",
      priority: HOOK_PRIORITY.MM_TRIM,
      name: "trim",
      handler: (msgs) => {
        order.push("trim");
        return { verdict: "modify", payload: [...msgs, "trim"] };
      },
    });

    const outcome = await chain.run("context", ["init"], undefined);
    assert.equal(outcome.verdict, "accept");
    assert.equal(outcome.modified, true);
    assert.deepEqual(order, ["security", "compact", "rlimit", "trim", "audit"]);
    assert.deepEqual(outcome.payload, ["init", "security", "compact", "trim", "audit"]);
  });

  it("HookChain drop short-circuits remaining hooks, and clone/unregisterByOwner isolate owners", async () => {
    const executed: string[] = [];
    const chain = new HookChain<{ call: string }>();

    chain.register({
      point: "call",
      priority: HOOK_PRIORITY.SECURITY,
      owner: "sec-mod",
      inheritable: true,
      handler: (sql) => {
        executed.push("gate");
        if (sql.includes("DROP")) {
          return { verdict: "drop", reason: "read-only policy" };
        }
      },
    });
    chain.register({
      point: "call",
      priority: HOOK_PRIORITY.USER,
      owner: "user-mod",
      inheritable: false,
      handler: () => {
        executed.push("user");
      },
    });

    const dropped = await chain.run("call", "DROP TABLE users", undefined);
    assert.equal(dropped.verdict, "drop");
    assert.equal(dropped.reason, "read-only policy");
    assert.deepEqual(executed, ["gate"]);

    const childChain = chain.clone((h) => h.inheritable === true);
    assert.equal(childChain.list("call").length, 1);
    assert.equal(childChain.list("call")[0]!.owner, "sec-mod");

    assert.equal(chain.unregisterByOwner("user-mod"), 1);
    assert.equal(chain.list("call").length, 1);
  });

  it("BoundedLruCache evicts least-recently-used entry and refreshes recency on get()", () => {
    const cache = new BoundedLruCache<string, number>(2);
    cache.set("a", 1);
    cache.set("b", 2);
    assert.equal(cache.get("a"), 1); // promotes "a", now "b" is oldest
    cache.set("c", 3);
    assert.equal(cache.has("b"), false);
    assert.equal(cache.get("a"), 1);
    assert.equal(cache.get("c"), 3);
    assert.equal(cache.size, 2);
  });

  it("truncateHeadTail & boundary-aware containsToken preserve AUD-029 semantics", () => {
    const giant = "HEADER\n" + "x".repeat(500) + "\nFATAL_CAUSE";
    const cut = truncateHeadTail(giant, 100);
    assert.ok(cut.includes("HEADER"));
    assert.ok(cut.includes("FATAL_CAUSE"));
    assert.ok(cut.includes("[truncated"));

    assert.equal(normalizeText("  Three "), "3");
    assert.equal(containsToken("12", "2"), false);
    assert.equal(containsToken("13", "3"), false);
    assert.equal(containsToken("An octopus has 3 hearts.", "3"), true);
    assert.equal(containsToken("twenty", "20"), true);
  });

  it("HookChain rejects non-finite priorities and unknown/malformed verdicts fail-closed (F-05)", async () => {
    const chain = new HookChain<{ p: number }>();
    for (const badPriority of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.throws(
        () =>
          chain.register({
            point: "p",
            priority: badPriority,
            name: "bad-priority",
            handler: () => ({ verdict: "accept" }),
          }),
        (err) => isKernelError(err, "EINVAL")
      );
    }

    const unknownVerdictChain = new HookChain<{ p: number }>();
    unknownVerdictChain.register({
      point: "p",
      priority: HOOK_PRIORITY.SECURITY,
      name: "typo-gate",
      handler: () => ({ verdict: "deny", reason: "blocked" } as never),
    });
    await assert.rejects(
      () => unknownVerdictChain.run("p", 1, undefined),
      (err) => isKernelError(err, "EINVAL")
    );

    const badShapeChain = new HookChain<{ p: number }>();
    badShapeChain.register({
      point: "p",
      priority: HOOK_PRIORITY.SECURITY,
      name: "bad-shape",
      handler: () => "block" as never,
    });
    await assert.rejects(
      () => badShapeChain.run("p", 1, undefined),
      (err) => isKernelError(err, "EINVAL")
    );
  });
});
