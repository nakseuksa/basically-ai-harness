import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { BoundedLruCache } from "../lib/lru-cache.js";
import { getUserMessageText } from "./address-space.js";
import type { SummarizerFn } from "./types.js";

export function deterministicSummarizer(middle: AgentMessage[]): string {
  return middle
    .map((m) => {
      if (m.role === "user") {
        const text =
          typeof m.content === "string" ? m.content : contentText(m.content);
        return `- User: ${text.slice(0, 80)}`;
      }
      if (m.role === "assistant") {
        const text = contentText(m.content);
        return `- Assistant: ${text ? text.slice(0, 80) : "(tool calls)"}`;
      }
      if (m.role === "toolResult") {
        return `- Tool[${m.toolName}] => ${contentText(m.content).slice(0, 80)}`;
      }
      return `- ${m.role}`;
    })
    .join("\n");
}

export function buildMiddleCacheKey(middle: readonly AgentMessage[]): string {
  return middle
    .map((m) => {
      const ts = "timestamp" in m ? String(m.timestamp ?? "") : "";
      if (m.role === "user") {
        return `u:${ts}:${getUserMessageText(m).slice(0, 64)}`;
      }
      if (m.role === "assistant") {
        return `a:${ts}:${contentText(m.content).slice(0, 64)}`;
      }
      if (m.role === "toolResult") {
        return `t:${m.toolName}:${ts}:${contentText(m.content).slice(0, 64)}`;
      }
      return `${m.role}:${ts}`;
    })
    .join("|");
}

/**
 * Bounded LRU swap cache for compacted history summaries (analogous to Linux swapper_space).
 * AUD-021: caches summaries by segment signature and degrades gracefully to
 * deterministicSummarizer whenever a custom LLM summarizer throws.
 */
export class SummarySwapCache {
  private readonly cache: BoundedLruCache<string, string>;

  constructor(maxEntries: number = 128) {
    this.cache = new BoundedLruCache<string, string>(maxEntries);
  }

  get size(): number {
    return this.cache.size;
  }

  async resolve(
    middle: AgentMessage[],
    summarizer: SummarizerFn = deterministicSummarizer
  ): Promise<string> {
    const key = buildMiddleCacheKey(middle);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    let summary: string;
    try {
      summary = await summarizer(middle);
    } catch {
      summary = deterministicSummarizer(middle);
    }
    this.cache.set(key, summary);
    return summary;
  }

  clear(): void {
    this.cache.clear();
  }
}
