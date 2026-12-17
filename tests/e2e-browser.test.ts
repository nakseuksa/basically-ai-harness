import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createUmProviderArch } from "../arch/index.js";
import { BrowserDevice } from "../drivers/index.js";
import { isKernelError } from "../lib/index.js";
import { setupTopology } from "../topology/index.js";
import {
  DEMO_PASS,
  DEMO_USER,
  runHnUpvoter,
  startLocalHnServer,
  verifySuccessfulUpvote,
} from "../userland/hn-upvoter/index.js";

/**
 * AUD-009: Real Headless Chromium (Playwright) x LocalHnServer full-stack E2E test.
 * Run via: npm run test:e2e
 */
describe("E2E: Real Headless Playwright Browser x LocalHnServer Full Kernel Stack", () => {
  it("navigates sandbox -> parses real DOM -> triggers 302 login -> allowlisted auto-login replays vote -> server ground-truth flips", async () => {
    const server = await startLocalHnServer();
    try {
      const um = createUmProviderArch({ providerId: "um-e2e-browser" });
      const runtime = await setupTopology({
        includeBuiltinProviders: false,
        providers: [um.arch],
      });

      um.faux.setResponses([
        fauxAssistantMessage([
          fauxToolCall("browser_navigate", { url: server.baseUrl }),
        ]),
        fauxAssistantMessage([fauxToolCall("browser_get_stories", {})]),
        fauxAssistantMessage([
          fauxToolCall("browser_has_class", {
            selector: 'a[id="up_101"]',
            className: "nosee",
          }),
        ]),
        fauxAssistantMessage([
          fauxToolCall("browser_click", { selector: 'a[id="up_102"]' }),
        ]),
        fauxAssistantMessage("Upvote done (should not run extra summary turn)"),
      ]);

      const result = await runHnUpvoter(
        `Go to ${server.baseUrl} and upvote the top unvoted story`,
        um.getModel(),
        {
          runtime,
          autoLogin: { username: DEMO_USER, password: DEMO_PASS },
          browserOptions: {
            headless: true,
            navigationPolicy: { allowedOrigins: [server.baseUrl] },
          },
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

      const storiesEvent = result.trace
        .flatMap((i) => i.toolEvents)
        .find((e) => e.tool === "browser_get_stories");
      assert.ok(storiesEvent?.result.includes('"id": "101"'));
      assert.ok(storiesEvent?.result.includes('"alreadyVoted": true'));
      assert.ok(storiesEvent?.result.includes('"id": "102"'));
      assert.ok(storiesEvent?.result.includes('"alreadyVoted": false'));

      const classEvent = result.trace
        .flatMap((i) => i.toolEvents)
        .find((e) => e.tool === "browser_has_class");
      assert.ok(classEvent?.result.includes('has class "nosee"'));

      // AUD-014: strict causal order [browser_click, harness_auto_login]
      const clickTurn = result.trace.find((i) =>
        i.toolEvents.some((e) => e.tool === "harness_auto_login")
      );
      assert.deepEqual(
        clickTurn?.toolEvents.map((e) => e.tool),
        ["browser_click", "harness_auto_login"]
      );

      // F-02: Real Chromium session enforces navigationPolicy (blocks file:// and unallowed origins)
      const guardedBrowser = new BrowserDevice({
        headless: true,
        navigationPolicy: { allowedOrigins: [server.baseUrl] },
      });
      await guardedBrowser.open();
      try {
        await assert.rejects(
          () => guardedBrowser.navigate("file:///etc/passwd"),
          (err) => isKernelError(err, "EACCES")
        );
        await assert.rejects(
          () => guardedBrowser.navigate("http://169.254.169.254/latest/meta-data/"),
          (err) => isKernelError(err, "EACCES")
        );
      } finally {
        await guardedBrowser.close();
      }
    } finally {
      await server.close();
    }
  });
});
