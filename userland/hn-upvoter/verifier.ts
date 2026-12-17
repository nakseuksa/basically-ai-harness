import type { VerifyResult } from "../../init/index.js";
import type { TaskExecutionResult } from "../../kernel/index.js";
import { FRONTPAGE_PATTERN, type StorySummary } from "./tools.js";

/**
 * AUD-001 + AUD-002 + AUD-017:
 * - Rejects clicking alreadyVoted=true trap stories.
 * - Accepts frontpage landing URLs with query/hash (/news?p=1).
 * - Accepts vote replay completed via harness_auto_login.
 */
export function verifySuccessfulUpvote(
  result: TaskExecutionResult
): VerifyResult {
  const allEvents = result.trace.flatMap((iter) => iter.toolEvents);

  const alreadyVotedIds = new Set<string>();
  for (const e of allEvents) {
    if (e.tool === "browser_get_stories" && !e.isError) {
      try {
        const stories = JSON.parse(e.result) as StorySummary[];
        if (Array.isArray(stories)) {
          for (const s of stories) {
            if (s && s.alreadyVoted && typeof s.id === "string") {
              alreadyVotedIds.add(s.id);
            }
          }
        }
      } catch {
        // Ignore non-JSON tool output
      }
    }
  }

  let clickedTrapId: string | null = null;
  for (const e of allEvents) {
    if (e.tool === "browser_click" && !e.isError) {
      const match = JSON.stringify(e.args).match(/up_(\d+)/);
      const landingUrl = (e.result.split("now at ")[1]?.split("\n")[0] ?? "").trim();
      if (match && FRONTPAGE_PATTERN.test(landingUrl)) {
        const storyId = match[1]!;
        if (alreadyVotedIds.has(storyId)) {
          clickedTrapId = storyId;
          continue;
        }
        return {
          passed: true,
          reason: `Upvote click confirmed for story ${storyId} — landed on ${landingUrl}`,
        };
      }
    }

    if (e.tool === "harness_auto_login" && !e.isError) {
      const replayedId =
        typeof e.args.replayedVoteId === "string" ? e.args.replayedVoteId : "";
      const redirectedTo =
        e.result.match(/redirected to (\S+)/)?.[1]?.replace(/[.,)]+$/, "") ?? "";
      if (
        replayedId &&
        !alreadyVotedIds.has(replayedId) &&
        FRONTPAGE_PATTERN.test(redirectedTo)
      ) {
        return {
          passed: true,
          reason: `Upvote replayed via auto-login for story ${replayedId} — landed on ${redirectedTo}`,
        };
      }
    }
  }

  if (clickedTrapId) {
    return {
      passed: false,
      reason: `Clicked story ${clickedTrapId}, which was already voted (alreadyVoted=true). Pick an unvoted story instead.`,
    };
  }

  return {
    passed: false,
    reason:
      "No successful upvote click on an unvoted story found in trace (model may have skipped tools or login failed)",
  };
}
