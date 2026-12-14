import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { BrowserSession } from "../agent/browser.js";
import { createModelRuntime } from "../agent/2-model.js";
import { runHarness, verifySuccessfulUpvote } from "../agent/6-harness.js";

function createMockBrowser(landingUrl: string = "https://news.ycombinator.com/news") {
  let closed = false;
  let url = "about:blank";
  const session = {
    open: async () => {},
    navigate: async (u: string) => { url = u; return `Navigated to ${u}`; },
    getUrl: async () => url,
    getText: async () => "HN",
    fill: async () => "Filled",
    click: async (sel: string) => {
      url = landingUrl;
      const m = sel.match(/up_(\d+)/);
      const idPart = m ? `element id="up_${m[1]}"` : `"${sel}"`;
      return `Clicked ${idPart} — now at ${url}`;
    },
    getStories: async () =>
      JSON.stringify([
        { rank: 1, id: "41", title: "Already Voted Trap Story", alreadyVoted: true },
        { rank: 2, id: "42", title: "Show HN: Pi SDK", alreadyVoted: false },
      ]),
    hasClass: async () => "no",
    close: async () => { closed = true; },
  } as unknown as BrowserSession;
  return { session, isClosed: () => closed };
}

describe("Lesson 10: Pi SDK 语义校验与诊断反馈自愈重试", () => {
  it("10.1 模型跳过工具瞎编 -> Verify 抓捕 -> 将诊断原因注入第 2 次重试后成功", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-10-retry" });
    modelRuntime.registerNativeProvider(faux.provider);

    let secondAttemptPrompt = "";
    const created: ReturnType<typeof createMockBrowser>[] = [];

    faux.setResponses([
      fauxAssistantMessage("我已经帮你在 Hacker News 点赞成功了！"),
      (ctx) => {
        const firstUser = ctx.messages.find((m) => m.role === "user");
        secondAttemptPrompt = firstUser
          ? typeof firstUser.content === "string"
            ? firstUser.content
            : contentText(firstUser.content)
          : "";
        return fauxAssistantMessage([
          fauxToolCall("browser_navigate", { url: "https://news.ycombinator.com" }),
        ]);
      },
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
    ]);

    const result = await runHarness("给未点赞文章点赞", faux.getModel(), {
      modelRuntime,
      maxAttempts: 2,
      verify: verifySuccessfulUpvote,
      autoLogin: false,
      sessionFactory: () => {
        const b = createMockBrowser();
        created.push(b);
        return b.session;
      },
    });

    assert.equal(result.attempts, 2);
    assert.equal(created.length, 2);
    assert.equal(created[0]!.isClosed(), true);
    assert.equal(created[1]!.isClosed(), true);
    assert.ok(secondAttemptPrompt.includes("[Harness Verification Feedback from Attempt 1]"));
    assert.equal(result.verification?.passed, true);
    assert.equal(result.stoppedBy, "success");
  });

  it("10.2 达到 maxAttempts 仍未通过校验时如实返回 FAIL", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-10-fail" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage("第 1 次瞎编"),
      fauxAssistantMessage("第 2 次继续瞎编"),
    ]);

    const result = await runHarness("点赞文章", faux.getModel(), {
      modelRuntime,
      maxAttempts: 2,
      verify: verifySuccessfulUpvote,
      autoLogin: false,
      sessionFactory: () => createMockBrowser().session,
    });

    assert.equal(result.attempts, 2);
    assert.equal(result.verification?.passed, false);
  });

  it("10.3 AUD-001 & AUD-015 回归：点击已投票陷阱文章 up_41 必须被拒判，并携轨迹摘要重试成功", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-10-aud001" });
    modelRuntime.registerNativeProvider(faux.provider);

    let secondAttemptPrompt = "";
    faux.setResponses([
      // Attempt 1：模型偷懒点了 rank=1 的已投票陷阱文章 up_41
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_41"]' })]),
      fauxAssistantMessage("我点了第一篇文章 up_41。"),
      // Attempt 2：收到诊断 + 轨迹摘要后，改为点击未投票文章 up_42
      (ctx) => {
        const firstUser = ctx.messages.find((m) => m.role === "user");
        secondAttemptPrompt = firstUser
          ? typeof firstUser.content === "string"
            ? firstUser.content
            : contentText(firstUser.content)
          : "";
        return fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]);
      },
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
    ]);

    const result = await runHarness("给未点赞文章点赞", faux.getModel(), {
      modelRuntime,
      maxAttempts: 2,
      verify: verifySuccessfulUpvote,
      autoLogin: false,
      sessionFactory: () => createMockBrowser().session,
    });

    assert.equal(result.attempts, 2);
    assert.ok(secondAttemptPrompt.includes("alreadyVoted=true"));
    assert.ok(secondAttemptPrompt.includes("Summary of actions taken in Attempt 1"));
    assert.ok(secondAttemptPrompt.includes("browser_click"));
    assert.equal(result.verification?.passed, true);
    assert.equal(result.stoppedBy, "success");
  });

  it("10.4 AUD-017 回归：点赞后落点 URL 携带 query string (/news?p=1) 仍通过验证", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-10-aud017" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
    ]);

    const result = await runHarness("给未点赞文章点赞", faux.getModel(), {
      modelRuntime,
      maxAttempts: 1,
      verify: verifySuccessfulUpvote,
      autoLogin: false,
      sessionFactory: () => createMockBrowser("https://news.ycombinator.com/news?p=1").session,
    });

    assert.equal(result.verification?.passed, true);
    assert.equal(result.stoppedBy, "success");
  });
});
