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
import { runLoop, type LoopResult, type ToolEvent } from "./5-loop.js";

export type HarnessOptions = {
  guardrails?: GuardrailFn;
  autoLogin?: { username: string; password: string } | false;
  modelRuntime?: ModelRuntime;
  sessionFactory?: () => BrowserSession;
};

export type HarnessResult = LoopResult & {
  task: string;
  model: string;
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

export async function runHarness(
  task: string,
  model: string | Model<Api>,
  options: HarnessOptions = {}
): Promise<HarnessResult> {
  // AUD-035：在 Harness 入口复用同一个 ModelRuntime
  const modelRuntime = options.modelRuntime ?? (await createModelRuntime());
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
          // AUD-011：仅在可能触发跳转的工具执行后检查登录页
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
            // AUD-002：若服务端回放了投票并跳回首页，明确提示模型核验目标状态，不再误导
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
            // AUD-011：登录异常不再静默吞掉，显式作为错误事件上报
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
      modelRuntime,
    });

    const modelName = typeof model === "string" ? model : `${model.provider}/${model.id}`;
    return { ...result, task, model: modelName };
  } finally {
    await session.close();
  }
}

export function printHarnessResult(result: HarnessResult): void {
  console.log("\n─── Result ────────────────────────────────\n");
  console.log(result.answer);
  console.log(`\nStopped by: ${result.stoppedBy} after ${result.iterations} iteration(s)`);
}
