import type { ModelRef } from "../../arch/index.js";
import {
  BrowserDevice,
  createBrowserTools,
  type BrowserBackend,
  type BrowserSessionOptions,
} from "../../drivers/index.js";
import {
  runSupervised,
  type SupervisedResult,
  type VerifyResult,
} from "../../init/index.js";
import type { CreateTaskOptions, TaskExecutionResult } from "../../kernel/index.js";
import { setupTopology, type ComputeRuntime } from "../../topology/index.js";
import { attachHnUpvoterHooks } from "./hooks.js";
import { createHnStoriesTool, type StorySummary } from "./tools.js";

export interface HnUpvoterAttemptState {
  readonly browser: BrowserDevice;
}

export interface HnUpvoterOptions {
  readonly runtime?: ComputeRuntime;
  readonly verify?: (
    exec: TaskExecutionResult,
    state?: HnUpvoterAttemptState
  ) => Promise<VerifyResult> | VerifyResult;
  readonly maxAttempts?: number;
  readonly taskOptions?: CreateTaskOptions;
  readonly autoLogin?: { readonly username: string; readonly password: string } | false;
  readonly browserFactory?: () => BrowserDevice | BrowserBackend;
  readonly browserOptions?: BrowserSessionOptions;
  readonly storiesExtractor?: (browser: BrowserDevice) => Promise<StorySummary[]>;
}

/**
 * Declarative HN upvoter harness built on init/supervisor + drivers/browser + HN userland hooks.
 * Opens a fresh BrowserDevice per attempt and closes it automatically via task.resources.
 */
export async function runHnUpvoter(
  prompt: string,
  model: ModelRef,
  options: HnUpvoterOptions = {}
): Promise<SupervisedResult> {
  const runtime = options.runtime ?? (await setupTopology());
  const credentials =
    options.autoLogin === false
      ? null
      : options.autoLogin ??
        (process.env.HN_USERNAME && process.env.HN_PASSWORD
          ? { username: process.env.HN_USERNAME, password: process.env.HN_PASSWORD }
          : null);

  return runSupervised({
    runtime,
    model,
    prompt,
    maxAttempts: options.maxAttempts,
    taskOptions: options.taskOptions,
    setupAttempt: async ({ task }) => {
      const created = options.browserFactory
        ? options.browserFactory()
        : new BrowserDevice(options.browserOptions);
      const browser =
        created instanceof BrowserDevice
          ? created
          : new BrowserDevice(
              created,
              "browser",
              options.browserOptions?.navigationPolicy
            );

      await browser.open();
      task.resources.mount("browser", browser, "owned");

      let storiesData: StorySummary[] = [];
      attachHnUpvoterHooks(task, {
        browser,
        credentials,
        getStories: () => storiesData,
      });

      const tools = [
        ...createBrowserTools(browser),
        createHnStoriesTool(browser, {
          storiesExtractor: options.storiesExtractor,
          onStoriesLoaded: (stories) => {
            storiesData = stories;
          },
        }),
      ];

      return { tools, state: { browser } };
    },
    verify: options.verify
      ? (exec, state) => options.verify!(exec, state)
      : undefined,
  });
}

export function printSupervisedResult(result: SupervisedResult): void {
  console.log("\n─── Result ────────────────────────────────\n");
  console.log(result.answer);
  console.log(
    `\nStopped by: ${result.stoppedBy} after ${result.iterations} iteration(s)`
  );
  console.log(`Attempts:   ${result.attempts}`);
  if (result.verification) {
    console.log(
      `Verify:     ${result.verification.passed ? "✓ PASS" : "✗ FAIL"} — ${result.verification.reason}`
    );
  }
}
