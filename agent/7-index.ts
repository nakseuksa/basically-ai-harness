import "dotenv/config";
import { DEMO_PASS, DEMO_USER, startLocalHnServer } from "../web/local-hn-server.js";
import { printHarnessResult, runHarness } from "./6-harness.js";

async function main() {
  const model = process.env.MODEL ?? "openai/gpt-4o-mini";
  const customTarget = process.env.TARGET_URL?.trim();

  if (customTarget) {
    const task = `Go to ${customTarget}, call browser_get_stories, and upvote the highest-ranked unvoted story using selector a[id="up_STORYID"].`;
    const result = await runHarness(task, model);
    printHarnessResult(result);
    return;
  }

  const localServer = await startLocalHnServer();
  console.log(`Local HN Sandbox started at: ${localServer.baseUrl}`);
  try {
    const task = `Go to ${localServer.baseUrl}, call browser_get_stories, and upvote the highest-ranked unvoted story using selector a[id="up_STORYID"].`;
    const result = await runHarness(task, model, {
      autoLogin: { username: DEMO_USER, password: DEMO_PASS },
    });
    printHarnessResult(result);
  } finally {
    await localServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
