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

// AUD-017: Anchored frontpage landing URL matcher (allows optional ?query or #hash)
export const FRONTPAGE_PATTERN =
  /^https?:\/\/(?:news\.ycombinator\.com|127\.0\.0\.1:\d+|localhost:\d+)\/(?:news)?(?:[?#].*)?$/i;

const FRONTPAGE_HOSTS = new Set(["news.ycombinator.com", "127.0.0.1", "localhost"]);
const CLICKED_UPVOTE_PATTERN =
  /^Clicked element id="up_(\d+)" — now at (\S+)/;

/**
 * Strictly validate an HN frontpage landing URL using WHATWG URL parsing
 * (prevents unanchored substring spoofing such as https://evil.com/?u=news.ycombinator.com/).
 */
export function isFrontpageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (!FRONTPAGE_HOSTS.has(host)) {
      return false;
    }
    return parsed.pathname === "/" || parsed.pathname === "/news";
  } catch {
    return false;
  }
}

/**
 * Extract verified DOM upvote element ID and landing URL from a browser_click result.
 * Requires the exact `Clicked element id="up_<id>" — now at <url>` format emitted only
 * when the clicked DOM node actually carried id="up_<id>".
 */
export function extractClickedUpvoteResult(
  resultText: string
): { readonly storyId: string; readonly landingUrl: string } | null {
  const firstLine = resultText.split("\n")[0]?.trim() ?? "";
  const match = CLICKED_UPVOTE_PATTERN.exec(firstLine);
  if (!match) {
    return null;
  }
  return {
    storyId: match[1]!,
    landingUrl: match[2]!,
  };
}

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
