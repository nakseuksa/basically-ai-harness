import type { ModelRef } from "../../arch/index.js";
import {
  createWorkspaceTools,
  ResourceTable,
  WorkspaceDevice,
} from "../../drivers/index.js";
import type { FileSystem } from "../../fs/index.js";
import {
  runSupervised,
  type SupervisedResult,
  type VerifyResult,
} from "../../init/index.js";
import type { CreateTaskOptions } from "../../kernel/index.js";
import { setupTopology, type ComputeRuntime } from "../../topology/index.js";

export interface CodingAgentOptions {
  readonly workspaceRoot?: string;
  readonly fs?: FileSystem;
  readonly task: string;
  readonly model: ModelRef;
  readonly verify?: (ws: WorkspaceDevice) => Promise<VerifyResult> | VerifyResult;
  readonly maxAttempts?: number;
  readonly taskOptions?: CreateTaskOptions;
  readonly runtime?: ComputeRuntime;
}

/**
 * Sandboxed coding agent built on init/supervisor + drivers/workspace.
 * Mounts WorkspaceDevice as a job-scoped resource so edits persist across
 * verification retries and the device closes automatically after final verify.
 */
export async function runCodingAgent(
  options: CodingAgentOptions
): Promise<SupervisedResult> {
  if (!options.fs && !options.workspaceRoot) {
    throw new Error("CodingAgentOptions requires either workspaceRoot or fs.");
  }
  const runtime = options.runtime ?? (await setupTopology());
  const workspace = new WorkspaceDevice(options.fs ?? options.workspaceRoot!);
  await workspace.open();

  const jobResources = new ResourceTable();
  jobResources.mount("workspace", workspace, "owned");

  const tools = createWorkspaceTools(workspace);

  return runSupervised({
    runtime,
    model: options.model,
    prompt: options.task,
    maxAttempts: options.maxAttempts,
    jobResources,
    taskOptions: {
      ...options.taskOptions,
      mm: {
        systemPrompt:
          "You are a disciplined software engineering agent operating inside a sandbox workspace. Inspect files before editing with replace_in_file.",
        ...options.taskOptions?.mm,
      },
    },
    setupAttempt: () => ({ tools }),
    verify: options.verify ? () => options.verify!(workspace) : undefined,
  });
}
