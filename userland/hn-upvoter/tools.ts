import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  attachToolCapabilities,
  type BrowserDevice,
  type KernelToolDefinition,
} from "../../drivers/index.js";

export interface StorySummary {
  readonly rank: number;
  readonly id: string;
  readonly title: string;
  readonly alreadyVoted: boolean;
}

// AUD-017: Allow optional query string (?p=1) or hash (#...) on frontpage landing URLs
export const FRONTPAGE_PATTERN =
  /(?:news\.ycombinator\.com|127\.0\.0\.1:\d+|localhost:\d+)\/(news)?(?:[?#].*)?$/;

/**
 * Extract structured Hacker News front-page stories via BrowserDevice.evaluate().
 * Lives strictly in userland/hn-upvoter so drivers/browser remains domain-agnostic.
 */
export async function extractHnStories(
  browser: BrowserDevice
): Promise<StorySummary[]> {
  return browser.evaluate(() => {
    const doc = (globalThis as { document?: Document }).document;
    if (!doc) return [];
    return Array.from(doc.querySelectorAll(".athing")).map((row, i) => {
      const id = row.id;
      const title =
        row.querySelector(".titleline a")?.textContent?.trim() ?? "(no title)";
      const upvoteEl = doc.querySelector(`#up_${id}`);
      const alreadyVoted = upvoteEl?.classList.contains("nosee") ?? true;
      return { rank: i + 1, id, title, alreadyVoted };
    });
  });
}

export interface HnStoriesToolOptions {
  readonly storiesExtractor?: (browser: BrowserDevice) => Promise<StorySummary[]>;
  readonly onStoriesLoaded?: (stories: StorySummary[]) => void;
}

export function createHnStoriesTool(
  browser: BrowserDevice,
  options: HnStoriesToolOptions = {}
): KernelToolDefinition {
  const extractor = options.storiesExtractor ?? extractHnStories;

  return attachToolCapabilities(
    defineTool({
      name: "browser_get_stories",
      label: "Browser Get Stories",
      description:
        "Get a structured list of Hacker News stories on the current page — rank, story ID, title, and whether you've already voted. Use this instead of browser_get_text to accurately identify which story to upvote.",
      promptSnippet: "List Hacker News front-page stories with IDs and vote status",
      parameters: Type.Object({}),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async () => {
        const stories = await extractor(browser);
        options.onStoriesLoaded?.(stories);
        return {
          content: [{ type: "text", text: JSON.stringify(stories, null, 2) }],
          details: { count: stories.length },
        };
      },
    }),
    ["net:read"]
  );
}
