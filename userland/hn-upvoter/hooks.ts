import type { BrowserDevice } from "../../drivers/index.js";
import type { AgentTask } from "../../kernel/index.js";
import { HOOK_PRIORITY } from "../../lib/index.js";
import { createUrlAllowlist } from "../../security/index.js";
import {
  extractClickedUpvoteResult,
  isFrontpageUrl,
  type StorySummary,
} from "./tools.js";

const NAVIGATION_TOOLS = new Set(["browser_click", "browser_navigate"]);

/**
 * AUD-011: Strictly allowlisted Hacker News & local sandbox login endpoints.
 */
export const isAllowedHnLoginUrl = createUrlAllowlist({
  hosts: ["news.ycombinator.com", "127.0.0.1", "localhost"],
  paths: ["/login", "/vote"],
});

export interface HnUpvoterHooksOptions {
  readonly browser: BrowserDevice;
  readonly credentials?: { readonly username: string; readonly password: string } | null;
  readonly getStories: () => readonly StorySummary[];
}

function formatSuccessReason(
  storyId: string,
  stories: readonly StorySummary[]
): string {
  const story = stories.find((s) => s.id === storyId);
  if (story?.title && story?.rank) {
    return `Successfully upvoted "${story.title}" (rank ${story.rank})`;
  }
  return `Successfully upvoted story ID ${storyId}`;
}

/**
 * Attach HN domain hooks onto task.hooks at HOOK_PRIORITY.USER:
 * 1. Early-success stop signal when an unvoted story upvote lands on frontpage (AUD-001).
 * 2. Allowlisted auto-login & vote replay recovery writing causal AuditAuxEvent (AUD-002/011/014).
 */
export function attachHnUpvoterHooks(
  task: AgentTask,
  options: HnUpvoterHooksOptions
): void {
  const knownAlreadyVotedIds = new Set<string>();

  const syncAlreadyVoted = () => {
    knownAlreadyVotedIds.clear();
    for (const s of options.getStories()) {
      if (s.alreadyVoted) {
        knownAlreadyVotedIds.add(s.id);
      }
    }
  };

  task.hooks.register({
    point: "syscall_exit",
    priority: HOOK_PRIORITY.USER,
    name: "hn-upvoter:post-tool",
    owner: "hn-upvoter",
    handler: async (payload, { task: currentTask }) => {
      // AUD-014: Skip errored or blocked calls
      if (payload.isError) {
        return { verdict: "accept" };
      }

      const resultText = payload.content
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text!)
        .join("\n");

      if (payload.toolName === "browser_get_stories") {
        syncAlreadyVoted();
        return { verdict: "accept" };
      }

      // 1. Direct upvote click detection (AUD-001: require verified DOM element id="up_<id>" + frontpage URL)
      if (payload.toolName === "browser_click") {
        const clicked = extractClickedUpvoteResult(resultText);
        if (clicked && isFrontpageUrl(clicked.landingUrl)) {
          syncAlreadyVoted();
          if (!knownAlreadyVotedIds.has(clicked.storyId)) {
            currentTask.stop.raise({
              kind: "success",
              reason: formatSuccessReason(clicked.storyId, options.getStories()),
              source: "hn-upvoter:click",
            });
            return { verdict: "accept" };
          }
        }
      }

      // 2. Allowlisted auto-login recovery after navigation/click redirects
      if (options.credentials && NAVIGATION_TOOLS.has(payload.toolName)) {
        let currentUrl = "";
        try {
          currentUrl = await options.browser.getUrl();
        } catch {
          return { verdict: "accept" };
        }
        if (!isAllowedHnLoginUrl(currentUrl)) {
          return { verdict: "accept" };
        }

        try {
          const parsedLoginUrl = new URL(currentUrl);
          const pendingVoteId =
            parsedLoginUrl.searchParams.get("goto") === "vote"
              ? parsedLoginUrl.searchParams.get("id")?.trim() ?? ""
              : "";

          await options.browser.fill(
            "input[name='acct']",
            options.credentials.username
          );
          await options.browser.fill(
            "input[name='pw']",
            options.credentials.password
          );
          await options.browser.click("input[type='submit']");

          const landingUrl = await options.browser.getUrl();
          syncAlreadyVoted();

          const aux =
            pendingVoteId && isFrontpageUrl(landingUrl)
              ? {
                  tool: "harness_auto_login",
                  args: { url: currentUrl, replayedVoteId: pendingVoteId },
                  result: `Harness automatically logged in at ${currentUrl} and the server redirected to ${landingUrl} (vote replay requested for story ${pendingVoteId}). Verify target state if continuing.`,
                }
              : {
                  tool: "harness_auto_login",
                  args: { url: currentUrl },
                  result: `Harness automatically logged in at ${currentUrl} and landed at ${landingUrl}. Your previous action may not have been replayed—verify page state and retry the upvote if needed.`,
                };

          if (
            pendingVoteId &&
            isFrontpageUrl(landingUrl) &&
            !knownAlreadyVotedIds.has(pendingVoteId)
          ) {
            currentTask.stop.raise({
              kind: "success",
              reason: formatSuccessReason(pendingVoteId, options.getStories()),
              source: "hn-upvoter:auto-login",
            });
          }

          // AUD-014: Attach auxiliary record to originating toolCallId for strict causal trace order
          currentTask.audit.recordAux(payload.toolCallId, aux);
          return {
            verdict: "modify",
            payload: {
              ...payload,
              content: [
                ...payload.content,
                { type: "text", text: `\n[${aux.tool}] ${aux.result}` },
              ],
            },
          };
        } catch (err) {
          const aux = {
            tool: "harness_auto_login",
            args: { url: currentUrl },
            result: `Harness auto-login failed at ${currentUrl}: ${
              err instanceof Error ? err.message : String(err)
            }`,
            isError: true,
          };
          currentTask.audit.recordAux(payload.toolCallId, aux);
          return {
            verdict: "modify",
            payload: {
              ...payload,
              content: [
                ...payload.content,
                { type: "text", text: `\n[${aux.tool}] ${aux.result}` },
              ],
            },
          };
        }
      }

      return { verdict: "accept" };
    },
  });
}
