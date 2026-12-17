import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  contentText,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import type { BrowserBackend } from "../drivers/index.js";
import { setupTopology } from "../topology/index.js";
import {
  DEMO_PASS,
  DEMO_USER,
  FRONTPAGE_PATTERN,
  isAllowedHnLoginUrl,
  isFrontpageUrl,
  runHnUpvoter,
  startLocalHnServer,
  verifySuccessfulUpvote,
  type StorySummary,
} from "../userland/hn-upvoter/index.js";

const MOCK_STORIES: StorySummary[] = [
  { rank: 1, id: "41", title: "Already Voted Trap Story", alreadyVoted: true },
  { rank: 2, id: "42", title: "Show HN: Kernel Harness", alreadyVoted: false },
];

function createMockBrowserBackend(
  landingUrl: string = "https://news.ycombinator.com/news"
) {
  const state = {
    opened: false,
    closed: false,
    url: "about:blank",
    filled: [] as [string, string][],
    redirectNextClickToUrl: null as string | null,
  };

  const backend: BrowserBackend = {
    open: async () => {
      state.opened = true;
    },
    navigate: async (u) => {
      state.url = u;
      return `Navigated to ${u}`;
    },
    getUrl: async () => state.url,
    getText: async () => "HN front page",
    fill: async (sel, val) => {
      state.filled.push([sel, val]);
      return `Filled "${sel}"`;
    },
    click: async (sel) => {
      if (state.redirectNextClickToUrl) {
        const target = state.redirectNextClickToUrl;
        state.redirectNextClickToUrl = null;
        state.url = target;
        return `Clicked "${sel}" — now at ${state.url}`;
      }
      state.url = landingUrl;
      const m = sel.match(/up_(\d+)/);
      const idPart = m ? `element id="up_${m[1]}"` : `"${sel}"`;
      return `Clicked ${idPart} — now at ${state.url}`;
    },
    hasClass: async (sel, cls) => `"${sel}" has class "${cls}"`,
    evaluate: async <T,>(fn: () => T) => fn(),
    close: async () => {
      state.closed = true;
    },
  };

  return { state, backend };
}

describe("userland/hn-upvoter: Managed Browser, Allowlisted Auto-Login & Verify Retry", () => {
  it("happy path: opens browser, upvotes unvoted story, early-stops with success, and auto-closes", async () => {
    const um = createUmProviderArch({ providerId: "um-hn-ok" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    um.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("browser_navigate", { url: "https://news.ycombinator.com" }),
      ]),
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
      fauxAssistantMessage("redundant summary turn"),
    ]);

    const mock = createMockBrowserBackend();
    const res = await runHnUpvoter("Upvote top unvoted story", um.getModel(), {
      runtime,
      autoLogin: false,
      browserFactory: () => mock.backend,
      storiesExtractor: async () => MOCK_STORIES,
      verify: verifySuccessfulUpvote,
    });

    assert.equal(mock.state.opened, true);
    assert.equal(mock.state.closed, true);
    assert.equal(res.stoppedBy, "success");
    assert.equal(res.verification?.passed, true);
    assert.ok(res.answer.includes("Show HN: Kernel Harness"));
    assert.equal(um.faux.state.callCount, 3);
  });

  it("auto-login recovery preserves causal [browser_click, harness_auto_login] order (AUD-014) and blocks phishing (AUD-011)", async () => {
    assert.equal(isAllowedHnLoginUrl("https://news.ycombinator.com/login?goto=news"), true);
    assert.equal(isAllowedHnLoginUrl("http://127.0.0.1:43210/login?goto=vote&id=102"), true);
    assert.equal(isAllowedHnLoginUrl("https://evil.com/login"), false);
    assert.equal(isAllowedHnLoginUrl("https://news.ycombinator.com.evil.com/login"), false);

    const um = createUmProviderArch({ providerId: "um-hn-login" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    const mock = createMockBrowserBackend();
    mock.state.redirectNextClickToUrl =
      "https://news.ycombinator.com/login?goto=news";

    um.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
    ]);

    const res = await runHnUpvoter("Upvote story", um.getModel(), {
      runtime,
      browserFactory: () => mock.backend,
      storiesExtractor: async () => MOCK_STORIES,
      autoLogin: { username: "demo_user", password: "demo_password" },
    });

    assert.deepEqual(mock.state.filled, [
      ["input[name='acct']", "demo_user"],
      ["input[name='pw']", "demo_password"],
    ]);
    assert.equal(res.stoppedBy, "success");
    assert.equal(mock.state.closed, true);
    assert.deepEqual(
      res.trace[0]!.toolEvents.map((e) => e.tool),
      ["browser_click", "harness_auto_login"]
    );

    // AUD-011 phishing defense
    const phishUm = createUmProviderArch({ providerId: "um-hn-phish" });
    runtime.registerProvider(phishUm.arch);
    const phishMock = createMockBrowserBackend();
    phishMock.state.redirectNextClickToUrl = "https://evil.com/login";
    phishUm.faux.setResponses([
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
      fauxAssistantMessage("Aborted on untrusted login page."),
    ]);

    const phishRes = await runHnUpvoter("Click story", phishUm.getModel(), {
      runtime,
      browserFactory: () => phishMock.backend,
      storiesExtractor: async () => MOCK_STORIES,
      autoLogin: { username: "secret", password: "secret" },
    });
    assert.deepEqual(phishMock.state.filled, []);
    assert.equal(phishRes.stoppedBy, "model");
  });

  it("rejects alreadyVoted trap up_41 (AUD-001), injects trace summary on retry (AUD-015), and accepts /news?p=1 (AUD-017)", async () => {
    const um = createUmProviderArch({ providerId: "um-hn-trap" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    let secondPrompt = "";
    const mocks: ReturnType<typeof createMockBrowserBackend>[] = [];
    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_41"]' }),
      ]),
      fauxAssistantMessage("Clicked up_41."),
      (ctx) => {
        const firstUser = ctx.messages.find((m) => m.role === "user");
        secondPrompt = firstUser
          ? typeof firstUser.content === "string"
            ? firstUser.content
            : contentText(firstUser.content)
          : "";
        return fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]);
      },
      fauxAssistantMessage([
        fauxToolCall("browser_click", { selector: 'a[id="up_42"]' }),
      ]),
    ]);

    const res = await runHnUpvoter("Upvote unvoted story", um.getModel(), {
      runtime,
      maxAttempts: 2,
      autoLogin: false,
      verify: verifySuccessfulUpvote,
      storiesExtractor: async () => MOCK_STORIES,
      browserFactory: () => {
        const m = createMockBrowserBackend("https://news.ycombinator.com/news?p=1");
        mocks.push(m);
        return m.backend;
      },
    });

    assert.equal(res.attempts, 2);
    assert.equal(mocks.length, 2);
    assert.equal(mocks[0]!.state.closed, true);
    assert.equal(mocks[1]!.state.closed, true);
    assert.ok(secondPrompt.includes("alreadyVoted=true"));
    assert.ok(secondPrompt.includes("Summary of actions taken in Attempt 1"));
    assert.equal(res.verification?.passed, true);
    assert.equal(res.stoppedBy, "success");
  });

  it("LocalHnServer validates storyId (400/404 AUD-018) and replays vote after login (AUD-002)", async () => {
    const server = await startLocalHnServer();
    try {
      const home = await fetch(`${server.baseUrl}/`);
      const html = await home.text();
      assert.equal(home.status, 200);
      assert.ok(html.includes(".nosee { visibility: hidden; pointer-events: none; }"));
      assert.equal(server.isVoted("102"), false);

      const badVote = await fetch(`${server.baseUrl}/vote?id=999999`, {
        redirect: "manual",
      });
      assert.equal(badVote.status, 400);
      const notFound = await fetch(`${server.baseUrl}/missing`);
      assert.equal(notFound.status, 404);

      const unauth = await fetch(`${server.baseUrl}/vote?id=102`, {
        redirect: "manual",
      });
      assert.equal(unauth.status, 302);
      assert.equal(unauth.headers.get("location"), "/login?goto=vote&id=102");

      const login = await fetch(`${server.baseUrl}/login`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `acct=${DEMO_USER}&pw=${DEMO_PASS}&goto=vote&id=102`,
        redirect: "manual",
      });
      assert.equal(login.status, 302);
      assert.ok((login.headers.get("set-cookie") ?? "").includes("hn_auth=ok"));
      assert.equal(server.isVoted("102"), true);
    } finally {
      await server.close();
    }
  });

  it("rejects spoofed non-vote selectors containing up_<id> and spoofed frontpage URLs (F-12)", async () => {
    assert.equal(isFrontpageUrl("https://news.ycombinator.com/news?p=1"), true);
    assert.equal(isFrontpageUrl("http://127.0.0.1:5555/"), true);
    assert.equal(
      isFrontpageUrl("https://evil.com/?u=news.ycombinator.com/"),
      false
    );
    assert.equal(
      FRONTPAGE_PATTERN.test("https://evil.com/?u=news.ycombinator.com/"),
      false
    );

    const um = createUmProviderArch({ providerId: "um-hn-spoof" });
    const runtime = await setupTopology({
      includeBuiltinProviders: false,
      providers: [um.arch],
    });

    // Accurate backend: non-vote selector a[href="#story-42"]:not(#up_42) has NO element id="up_42"
    const honestBackend: BrowserBackend = {
      open: async () => {},
      navigate: async (u) => `Navigated to ${u}`,
      getUrl: async () => "https://news.ycombinator.com/news#story-42",
      getText: async () => "HN front page",
      fill: async (s) => `Filled "${s}"`,
      click: async (sel) =>
        `Clicked "${sel}" — now at https://news.ycombinator.com/news#story-42`,
      hasClass: async (s, c) => `"${s}" does not have class "${c}"`,
      evaluate: async <T,>(fn: () => T) => fn(),
      close: async () => {},
    };

    um.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
      fauxAssistantMessage([
        fauxToolCall("browser_click", {
          selector: 'a[href="#story-42"]:not(#up_42)',
        }),
      ]),
      fauxAssistantMessage("Clicked title link instead of upvote."),
    ]);

    const res = await runHnUpvoter("Upvote top unvoted story", um.getModel(), {
      runtime,
      autoLogin: false,
      maxAttempts: 1,
      browserFactory: () => honestBackend,
      storiesExtractor: async () => MOCK_STORIES,
      verify: verifySuccessfulUpvote,
    });

    // Neither early-stop hook nor verifySuccessfulUpvote may accept the spoofed click
    assert.equal(res.stoppedBy, "model");
    assert.equal(res.verification?.passed, false);
  });
});
