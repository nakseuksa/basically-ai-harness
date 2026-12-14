import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { BrowserSession } from "../agent/browser.js";
import { createModelRuntime } from "../agent/2-model.js";
import { runHarness, verifySuccessfulUpvote } from "../agent/6-harness.js";
import { DEMO_PASS, DEMO_USER, startLocalHnServer } from "../web/local-hn-server.js";

/**
 * AUD-009：真实 Headless Chromium (Playwright) × LocalHnServer 全链路端到端测试。
 * 运行方式：npm run test:e2e
 */
describe("E2E: 真实 Headless Playwright 浏览器 × LocalHnServer 全链路联调", () => {
  it("E2E-1 导航靶场 -> 解析真实 DOM -> 点击未投票文章触发 302 登录 -> 白名单自动登录回放投票 -> 服务端真实状态翻转", async () => {
    const server = await startLocalHnServer();
    try {
      const modelRuntime = await createModelRuntime();
      const faux = fauxProvider({ provider: "e2e-browser-ok" });
      modelRuntime.registerNativeProvider(faux.provider);

      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("browser_navigate", { url: server.baseUrl })]),
        fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
        fauxAssistantMessage([
          fauxToolCall("browser_has_class", { selector: 'a[id="up_101"]', className: "nosee" }),
        ]),
        fauxAssistantMessage([fauxToolCall("browser_click", { selector: 'a[id="up_102"]' })]),
        fauxAssistantMessage("投票完成（不应额外消耗总结轮）"),
      ]);

      const result = await runHarness(
        `Go to ${server.baseUrl} and upvote the top unvoted story`,
        faux.getModel(),
        {
          modelRuntime,
          autoLogin: { username: DEMO_USER, password: DEMO_PASS },
          sessionFactory: () => new BrowserSession({ headless: true }),
          verify: (exec) => {
            const traceCheck = verifySuccessfulUpvote(exec);
            const serverVoted = server.isVoted("102");
            return {
              passed: traceCheck.passed && serverVoted,
              reason: serverVoted
                ? `Real browser E2E passed (${traceCheck.reason})`
                : `Server did not record vote for 102 (${traceCheck.reason})`,
            };
          },
          maxAttempts: 1,
        }
      );

      assert.equal(server.isVoted("102"), true);
      assert.equal(result.stoppedBy, "success");
      assert.equal(result.verification?.passed, true);

      // 验证真实 DOM 解析出了 101(alreadyVoted=true) 与 102(alreadyVoted=false)
      const storiesEvent = result.trace
        .flatMap((i) => i.toolEvents)
        .find((e) => e.tool === "browser_get_stories");
      assert.ok(storiesEvent?.result.includes('"id": "101"'));
      assert.ok(storiesEvent?.result.includes('"alreadyVoted": true'));
      assert.ok(storiesEvent?.result.includes('"id": "102"'));
      assert.ok(storiesEvent?.result.includes('"alreadyVoted": false'));

      // 验证真实 CSS class 检测准确识别 .nosee
      const classEvent = result.trace
        .flatMap((i) => i.toolEvents)
        .find((e) => e.tool === "browser_has_class");
      assert.ok(classEvent?.result.includes('has class "nosee"'));

      // 验证 Trace 因果时序严格为 [browser_click, harness_auto_login]（AUD-014）
      const clickTurn = result.trace.find((i) =>
        i.toolEvents.some((e) => e.tool === "harness_auto_login")
      );
      assert.deepEqual(
        clickTurn?.toolEvents.map((e) => e.tool),
        ["browser_click", "harness_auto_login"]
      );
    } finally {
      await server.close();
    }
  });
});
