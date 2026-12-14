import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { BrowserSession } from "../agent/browser.js";
import { createModelRuntime } from "../agent/2-model.js";
import { isAllowedLoginUrl, runHarness } from "../agent/6-harness.js";
import { DEMO_PASS, DEMO_USER, startLocalHnServer } from "../web/local-hn-server.js";

function createMockBrowser() {
  const state = {
    opened: false,
    closed: false,
    url: "about:blank",
    filled: [] as [string, string][],
    redirectNextClickToUrl: null as string | null,
  };

  const session = {
    open: async () => { state.opened = true; },
    navigate: async (url: string) => { state.url = url; return `Navigated to ${url}`; },
    getUrl: async () => state.url,
    getText: async () => "HN front page",
    fill: async (sel: string, val: string) => { state.filled.push([sel, val]); return `Filled "${sel}"`; },
    click: async (sel: string) => {
      if (state.redirectNextClickToUrl) {
        const target = state.redirectNextClickToUrl;
        state.redirectNextClickToUrl = null;
        state.url = target;
        return `Clicked "${sel}" — now at ${state.url}`;
      }
      state.url = "https://news.ycombinator.com/news";
      return `Clicked element id="up_42" — now at ${state.url}`;
    },
    getStories: async () =>
      JSON.stringify([
        { rank: 1, id: "41", title: "Already Voted Story", alreadyVoted: true },
        { rank: 2, id: "42", title: "Show HN: Pi SDK Harness", alreadyVoted: false },
      ]),
    hasClass: async (sel: string, cls: string) => `"${sel}" has class "${cls}"`,
    close: async () => { state.closed = true; },
  } as unknown as BrowserSession;

  return { state, session };
}

describe("Lesson 09: 浏览器环境托管与内置本地靶场 LocalHnServer", () => {
  it("9.1 端到端成功路径：打开浏览器 -> 工具调用 -> 点赞提前刹停 -> 自动关闭", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-09-ok" });
    modelRuntime.registerNativeProvider(faux.provider);

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_navigate", { url: "https://news.ycombinator.com" })]),
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
      fauxAssistantMessage("不应调用的冗余轮次"),
    ]);

    const mock = createMockBrowser();
    const result = await runHarness("给未点赞文章点赞", faux.getModel(), {
      modelRuntime,
      sessionFactory: () => mock.session,
      autoLogin: false,
    });

    assert.equal(mock.state.opened, true);
    assert.equal(mock.state.closed, true);
    assert.equal(result.stoppedBy, "success");
    assert.ok(result.answer.includes("Show HN: Pi SDK Harness"));
    assert.equal(faux.state.callCount, 3);
  });

  it("9.2 自动登录恢复与 Trace 因果顺序对齐（AUD-014 回归）", async () => {
    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-09-login" });
    modelRuntime.registerNativeProvider(faux.provider);

    const mock = createMockBrowser();
    mock.state.redirectNextClickToUrl = "https://news.ycombinator.com/login?goto=news";

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
    ]);

    const result = await runHarness("点赞文章", faux.getModel(), {
      modelRuntime,
      sessionFactory: () => mock.session,
      autoLogin: { username: "demo_user", password: "demo_password" },
    });

    assert.deepEqual(mock.state.filled, [
      ["input[name='acct']", "demo_user"],
      ["input[name='pw']", "demo_password"],
    ]);
    assert.equal(result.stoppedBy, "success");
    assert.equal(mock.state.closed, true);

    // AUD-014：Trace 中必须先记录触发跳转的 browser_click，再紧随 harness_auto_login
    const firstTurnTools = result.trace[0]!.toolEvents.map((e) => e.tool);
    assert.deepEqual(firstTurnTools, ["browser_click", "harness_auto_login"]);
  });

  it("9.3 LocalHnServer 真实 HTTP 验证：.nosee CSS、400/404 校验与登录后投票回放（AUD-002 & AUD-018 回归）", async () => {
    const server = await startLocalHnServer();
    try {
      const home = await fetch(`${server.baseUrl}/`);
      const html = await home.text();
      assert.equal(home.status, 200);
      assert.ok(html.includes(".nosee { visibility: hidden; pointer-events: none; }"));
      assert.ok(html.includes('id="up_101" class="votearrow nosee"'));
      assert.ok(html.includes('id="up_102" class="votearrow"'));
      assert.equal(server.isVoted("102"), false);

      // AUD-018：非法 storyId 必须返回 400，未知路径必须返回 404
      const badVote = await fetch(`${server.baseUrl}/vote?id=999999`, { redirect: "manual" });
      assert.equal(badVote.status, 400);
      const notFound = await fetch(`${server.baseUrl}/does-not-exist`);
      assert.equal(notFound.status, 404);

      // 未登录投票 -> 302 /login?goto=vote&id=102
      const unauth = await fetch(`${server.baseUrl}/vote?id=102`, { redirect: "manual" });
      assert.equal(unauth.status, 302);
      const loginLocation = unauth.headers.get("location") ?? "";
      assert.equal(loginLocation, "/login?goto=vote&id=102");

      // AUD-002：GET /login 透传隐藏字段，POST /login 认证成功后直接回放投票并设 HttpOnly Cookie
      const loginPage = await (await fetch(`${server.baseUrl}${loginLocation}`)).text();
      assert.ok(loginPage.includes('name="goto" value="vote"'));
      assert.ok(loginPage.includes('name="id" value="102"'));

      const login = await fetch(`${server.baseUrl}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `acct=${DEMO_USER}&pw=${DEMO_PASS}&goto=vote&id=102`,
        redirect: "manual",
      });
      assert.equal(login.status, 302);
      const setCookie = login.headers.get("set-cookie") ?? "";
      assert.ok(setCookie.includes("hn_auth=ok"));
      assert.ok(setCookie.includes("HttpOnly"));
      assert.equal(login.headers.get("location"), "/news");
      assert.equal(server.isVoted("102"), true);
    } finally {
      await server.close();
    }
  });

  it("9.4 AUD-011 回归：自动登录域名/路径白名单拦截钓鱼页面 evil.com/login，绝不泄漏凭据", async () => {
    assert.equal(isAllowedLoginUrl("https://news.ycombinator.com/login?goto=news"), true);
    assert.equal(isAllowedLoginUrl("http://127.0.0.1:43210/login?goto=vote&id=102"), true);
    assert.equal(isAllowedLoginUrl("https://evil.com/login"), false);
    assert.equal(isAllowedLoginUrl("https://news.ycombinator.com.evil.com/login"), false);
    assert.equal(isAllowedLoginUrl("https://news.ycombinator.com/item?id=login"), false);

    const modelRuntime = await createModelRuntime();
    const faux = fauxProvider({ provider: "lesson-09-aud011" });
    modelRuntime.registerNativeProvider(faux.provider);

    const mock = createMockBrowser();
    mock.state.redirectNextClickToUrl = "https://evil.com/login";

    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_42"]' })]),
      fauxAssistantMessage("检测到外部陌生登录页，已放弃操作。"),
    ]);

    const result = await runHarness("点击文章", faux.getModel(), {
      modelRuntime,
      sessionFactory: () => mock.session,
      autoLogin: { username: "secret_user", password: "secret_password" },
    });

    assert.deepEqual(mock.state.filled, []);
    assert.equal(result.stoppedBy, "model");
  });
});
