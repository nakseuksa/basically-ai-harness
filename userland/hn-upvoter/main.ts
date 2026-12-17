import "dotenv/config";
import { printSupervisedResult, runHnUpvoter } from "./harness.js";
import { DEMO_PASS, DEMO_USER, startLocalHnServer } from "./local-hn-server.js";
import { verifySuccessfulUpvote } from "./verifier.js";

async function main() {
  const model = process.env.MODEL ?? "openai/gpt-4o-mini";
  const customTarget = process.env.TARGET_URL?.trim();

  if (customTarget) {
    const targetOrigin = new URL(customTarget).origin;
    const task = `Go to ${customTarget}, call browser_get_stories, and upvote the highest-ranked unvoted story using selector a[id="up_STORYID"].`;
    const result = await runHnUpvoter(task, model, {
      browserOptions: {
        navigationPolicy: { allowedOrigins: [targetOrigin] },
      },
      verify: verifySuccessfulUpvote,
      maxAttempts: 2,
    });
    printSupervisedResult(result);
    return;
  }

  const localServer = await startLocalHnServer();
  console.log(`Local HN Sandbox started at: ${localServer.baseUrl}`);
  try {
    const task = `Go to ${localServer.baseUrl}, call browser_get_stories, and upvote the highest-ranked unvoted story using selector a[id="up_STORYID"].`;
    const result = await runHnUpvoter(task, model, {
      autoLogin: { username: DEMO_USER, password: DEMO_PASS },
      browserOptions: {
        navigationPolicy: { allowedOrigins: [localServer.baseUrl] },
      },
      // AUD-001: Prefer server ground-truth verification on local sandbox
      verify: (exec) => {
        if (localServer.isVoted("102") || localServer.isVoted("103")) {
          const votedId = localServer.isVoted("102") ? "102" : "103";
          return {
            passed: true,
            reason: `Server ground-truth verified: story ${votedId} is now voted.`,
          };
        }
        const traceCheck = verifySuccessfulUpvote(exec);
        return {
          passed: false,
          reason: `Server state shows neither story 102 nor 103 was voted (${traceCheck.reason}).`,
        };
      },
      maxAttempts: 2,
    });
    printSupervisedResult(result);
  } finally {
    await localServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
