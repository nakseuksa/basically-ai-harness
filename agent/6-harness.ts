import type { Api, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { BrowserSession } from "./browser.js";
import { createTools, FRONTPAGE_PATTERN, type StorySummary } from "./1-tools.js";
import { createModelRuntime } from "./2-model.js";
import {
  combineGuardrails,
  defaultGuardrails,
  stopAfterUpvote,
  type GuardrailFn,
} from "./4-guardrails.js";
import {
  runLoop,
  type LoopIteration,
  type LoopResult,
  type ToolEvent,
} from "./5-loop.js";

export type VerifyResult = {
  passed: boolean;
  reason: string;
};

export type HarnessExecutionResult = LoopResult & {
  task: string;
  model: string;
};

export type HarnessOptions = {
  verify?: (result: HarnessExecutionResult) => VerifyResult;
  maxAttempts?: number;
  guardrails?: GuardrailFn;
  autoLogin?: { username: string; password: string } | false;
  modelRuntime?: ModelRuntime;
  sessionFactory?: () => BrowserSession;
};

export type HarnessResult = HarnessExecutionResult & {
  attempts: number;
  verification: VerifyResult | null;
};

const ALLOWED_LOGIN_HOSTS = new Set(["news.ycombinator.com", "127.0.0.1", "localhost"]);
const ALLOWED_LOGIN_PATHS = new Set(["/login", "/vote"]);
const NAVIGATION_TOOLS = new Set(["browser_click", "browser_navigate"]);

/**
 * AUD-011：严格校验自动登录页面白名单，绝不向第三方或钓鱼域名填写凭据。
 */
export function isAllowedLoginUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return (
      ALLOWED_LOGIN_HOSTS.has(parsed.hostname.toLowerCase()) &&
      ALLOWED_LOGIN_PATHS.has(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/**
 * AUD-015：将上次 attempt 的工具轨迹压缩为精简诊断摘要，供下一次反馈重试参考。
 */
export function summarizeTrace(trace: LoopIteration[], maxEvents: number = 6): string {
  const allEvents = trace.flatMap((iter) =>
    iter.toolEvents.map((e) => ({ iter: iter.index, ...e }))
  );
  if (allEvents.length === 0) {
    return "(no tools were called)";
  }
  const recent = allEvents.slice(-maxEvents);
  return recent
    .map((e) => {
      const compactArgs = JSON.stringify(e.args).slice(0, 80);
      const compactRes = e.result.replace(/\s+/g, " ").trim().slice(0, 120);
      const errTag = e.isError ? " [ERROR]" : "";
      return `- Turn ${e.iter}: ${e.tool}(${compactArgs})${errTag} => ${compactRes}`;
    })
    .join("\n");
}

export function buildAttemptTask(
  originalTask: string,
  attempt: number,
  lastFailureReason: string | null,
  lastTraceSummary?: string | null
): string {
  if (attempt <= 1 || !lastFailureReason) {
    return originalTask;
  }
  const traceBlock = lastTraceSummary
    ? `\nSummary of actions taken in Attempt ${attempt - 1}:\n${lastTraceSummary}`
    : "";
  return `${originalTask}

[Harness Verification Feedback from Attempt ${attempt - 1}]
Your previous attempt failed verification: ${lastFailureReason}${traceBlock}
You MUST address this failure explicitly using the available tools instead of guessing.`;
}

export async function runHarness(
  task: string,
  model: string | Model<Api>,
  options: HarnessOptions = {}
): Promise<HarnessResult> {
  // AUD-035：跨 attempt 复用同一个 ModelRuntime
  const sharedRuntime = options.modelRuntime ?? (await createModelRuntime());
  const effectiveOptions: HarnessOptions = { ...options, modelRuntime: sharedRuntime };
  const maxAttempts = Math.max(1, options.maxAttempts ?? 1);
  let lastFailureReason: string | null = null;
  let lastTraceSummary: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const effectiveTask = buildAttemptTask(
      task,
      attempt,
      lastFailureReason,
      lastTraceSummary
    );
    const exec = await runHarnessAttempt(effectiveTask, model, effectiveOptions);
    const verification = options.verify ? options.verify(exec) : null;
    const latest: HarnessResult = { ...exec, task, attempts: attempt, verification };

    if (!verification || verification.passed || attempt === maxAttempts) {
      return latest;
    }
    lastFailureReason = verification.reason;
    lastTraceSummary = summarizeTrace(exec.trace);
  }

  throw new Error("Harness finished without producing a result");
}

/**
 * AUD-001 + AUD-002 + AUD-017：
 * - 解析 trace 中的 browser_get_stories 记录，拒绝把点击 alreadyVoted=true 陷阱文章判为成功；
 * - 允许首页落点 URL 携带 query/hash（如 /news?p=1）；
 * - 认可经过认证回放并跳回首页的 harness_auto_login 投票完成事件。
 */
export function verifySuccessfulUpvote(
  result: HarnessExecutionResult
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
        // 忽略非 JSON 工具输出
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

export function printHarnessResult(result: HarnessResult): void {
  console.log("\n─── Result ────────────────────────────────\n");
  console.log(result.answer);
  console.log(`\nStopped by: ${result.stoppedBy} after ${result.iterations} iteration(s)`);
  console.log(`Attempts:   ${result.attempts}`);
  if (result.verification) {
    console.log(
      `Verify:     ${result.verification.passed ? "✓ PASS" : "✗ FAIL"} — ${result.verification.reason}`
    );
  }
}

async function runHarnessAttempt(
  task: string,
  model: string | Model<Api>,
  options: HarnessOptions
): Promise<HarnessExecutionResult> {
  const session = options.sessionFactory
    ? options.sessionFactory()
    : new BrowserSession();
  await session.open();

  let upvotedStory: { id: string; title?: string; rank?: number } | null = null;
  let storiesData: StorySummary[] = [];

  try {
    const tools = createTools(session, {
      onUpvoteSuccess: (storyId) => {
        const story = storiesData.find((s) => s.id === storyId);
        upvotedStory = { id: storyId, title: story?.title, rank: story?.rank };
      },
      onStoriesLoaded: (stories) => {
        storiesData = stories;
      },
    });

    const resolvedCreds =
      options.autoLogin === false
        ? null
        : options.autoLogin ??
          (process.env.HN_USERNAME && process.env.HN_PASSWORD
            ? { username: process.env.HN_USERNAME, password: process.env.HN_PASSWORD }
            : null);

    const loginHandler = resolvedCreds
      ? async (toolName: string): Promise<ToolEvent | null> => {
          if (!NAVIGATION_TOOLS.has(toolName)) {
            return null;
          }
          const currentUrl = await session.getUrl();
          if (!isAllowedLoginUrl(currentUrl)) {
            return null;
          }
          try {
            const parsedLoginUrl = new URL(currentUrl);
            const pendingVoteId =
              parsedLoginUrl.searchParams.get("goto") === "vote"
                ? parsedLoginUrl.searchParams.get("id")?.trim() ?? ""
                : "";

            await session.fill("input[name='acct']", resolvedCreds.username);
            await session.fill("input[name='pw']", resolvedCreds.password);
            await session.click("input[type='submit']");

            const landingUrl = await session.getUrl();
            if (pendingVoteId && FRONTPAGE_PATTERN.test(landingUrl)) {
              const story = storiesData.find((s) => s.id === pendingVoteId);
              if (!story?.alreadyVoted) {
                upvotedStory = {
                  id: pendingVoteId,
                  title: story?.title,
                  rank: story?.rank,
                };
              }
              return {
                tool: "harness_auto_login",
                args: { url: currentUrl, replayedVoteId: pendingVoteId },
                result: `Harness automatically logged in at ${currentUrl} and the server redirected to ${landingUrl} (vote replay requested for story ${pendingVoteId}). Verify target state if continuing.`,
              };
            }
            return {
              tool: "harness_auto_login",
              args: { url: currentUrl },
              result: `Harness automatically logged in at ${currentUrl} and landed at ${landingUrl}. Your previous action may not have been replayed—verify page state and retry the upvote if needed.`,
            };
          } catch (err) {
            return {
              tool: "harness_auto_login",
              args: { url: currentUrl },
              result: `Harness auto-login failed at ${currentUrl}: ${
                err instanceof Error ? err.message : String(err)
              }`,
              isError: true,
            };
          }
        }
      : undefined;

    const combinedGuardrails = combineGuardrails(
      stopAfterUpvote(() => upvotedStory),
      options.guardrails ?? defaultGuardrails
    );

    const result = await runLoop(model, task, tools, {
      guardrails: combinedGuardrails,
      afterToolExecution: loginHandler,
      modelRuntime: options.modelRuntime,
    });

    const modelName = typeof model === "string" ? model : `${model.provider}/${model.id}`;
    return { ...result, task, model: modelName };
  } finally {
    await session.close();
  }
}
