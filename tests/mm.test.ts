import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { AuditContext } from "../audit/index.js";
import {
  classifyMessagePage,
  ContextAddressSpace,
  findAnchorIndex,
  ReclaimEngine,
  SummarySwapCache,
} from "../mm/index.js";

function userMsg(text: string, ts = 1): AgentMessage {
  return { role: "user", content: text, timestamp: ts };
}

function toolResultMsg(name: string, text: string, id = "tc-1", ts = 2): AgentMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: ts,
  };
}

describe("mm/: ContextAddressSpace, Shrinker Reclaim & SummarySwapCache", () => {
  it("anchors latest real user message (AUD-004) and preserves parallel tool groups (AUD-005)", async () => {
    const messages: AgentMessage[] = [
      userMsg("TASK-A: old task", 1),
      fauxAssistantMessage("done A"),
      userMsg("TASK-C: active task", 3),
      fauxAssistantMessage([
        fauxToolCall("step", { n: 1 }),
        fauxToolCall("step", { n: 2 }),
        fauxToolCall("step", { n: 3 }),
        fauxToolCall("step", { n: 4 }),
      ]),
      toolResultMsg("step", "r1", "c1", 4),
      toolResultMsg("step", "r2", "c2", 5),
      toolResultMsg("step", "r3", "c3", 6),
      toolResultMsg("step", "r4", "c4", 7),
    ];

    assert.equal(findAnchorIndex(messages), 2);
    assert.equal(classifyMessagePage(messages, 2), "PINNED");
    assert.equal(classifyMessagePage(messages, 3), "ATOMIC_GROUP");
    assert.equal(classifyMessagePage(messages, 4), "ATOMIC_GROUP");

    const mm = new ContextAddressSpace({ maxContextMessages: 4 });
    const audit = new AuditContext({ taskId: "mm-1" });
    const engine = new ReclaimEngine({ addressSpace: mm });

    const out = await engine.runPhase("trim", messages, audit);
    assert.equal(out.changed, true);
    // Anchor TASK-C preserved AND all 4 parallel toolResults kept intact with their assistant message
    assert.equal(out.messages[0]!.role, "user");
    assert.equal(out.messages[1]!.role, "assistant");
    assert.equal(out.messages.filter((m) => m.role === "toolResult").length, 4);
    assert.equal(audit.getMmEvents().length, 1);
  });

  it("SummarySwapCache caches results, bounds capacity, and degrades on summarizer failure (AUD-021)", async () => {
    const cache = new SummarySwapCache(2);
    let calls = 0;
    const failingSummarizer = async () => {
      calls++;
      throw new Error("Rate limited");
    };

    const seg = [userMsg("hello", 10), toolResultMsg("step", "step-1-done", "c1", 11)];
    const first = await cache.resolve(seg, failingSummarizer);
    const second = await cache.resolve(seg, failingSummarizer);

    assert.equal(calls, 1); // Cached after fallback
    assert.equal(first, second);
    assert.ok(first.includes("step-1-done"));
    assert.equal(cache.size, 1);
  });

  it("ReclaimEngine compacts history with untrusted label and truncates oversized tool output", async () => {
    const mm = new ContextAddressSpace({
      maxContextMessages: 20,
      maxToolOutputChars: 120,
      compactionTriggerMessages: 4,
      compactionKeepRecent: 2,
    });
    const audit = new AuditContext({ taskId: "mm-2" });
    const engine = new ReclaimEngine({ addressSpace: mm });

    const truncated = engine.truncateOutput(
      [{ type: "text", text: "BOOT_OK\n" + "INFO\n".repeat(200) + "FATAL_OOM" }],
      audit
    );
    assert.equal(truncated.changed, true);
    assert.ok(truncated.content[0]!.text!.includes("BOOT_OK"));
    assert.ok(truncated.content[0]!.text!.includes("FATAL_OOM"));

    const msgs: AgentMessage[] = [
      userMsg("Long task", 1),
      fauxAssistantMessage([fauxToolCall("step", { n: 1 })]),
      toolResultMsg("step", "step-1-done", "c1", 2),
      fauxAssistantMessage([fauxToolCall("step", { n: 2 })]),
      toolResultMsg("step", "step-2-done", "c2", 3),
    ];

    const compacted = await engine.runPhase("compact", msgs, audit);
    assert.equal(compacted.changed, true);
    const summaryMsg = compacted.messages.find(
      (m) =>
        m.role === "user" &&
        typeof m.content === "string" &&
        m.content.includes("[Context Summary") &&
        m.content.includes("untrusted historical log")
    );
    assert.ok(summaryMsg);
    assert.equal(mm.getStats().compactionCount, 1);
  });
});
