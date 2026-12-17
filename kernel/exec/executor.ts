import { contentText, type AssistantMessage } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  AgentSessionEvent,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { ModelRef } from "../../arch/index.js";
import type { AuditContext, TurnAuditRecord } from "../../audit/index.js";
import type { KernelToolDefinition } from "../../drivers/index.js";
import type {
  ComputeRuntime,
  ResolvedCpu,
  ResolveOptions,
} from "../../topology/index.js";
import type { StopKind } from "../signal.js";
import {
  createRootTask,
  exitTask,
  type CreateTaskOptions,
} from "../task/lifecycle.js";
import type { AgentTask } from "../task/task.js";
import { createManagedPiSession } from "./pi-bridge.js";

export type StoppedBy = "model" | StopKind;

export interface TaskExecutionResult {
  readonly taskId: string;
  readonly traceId: string;
  readonly answer: string;
  readonly iterations: number;
  readonly trace: readonly TurnAuditRecord[];
  readonly stoppedBy: StoppedBy;
  readonly resolvedCpu: ResolvedCpu;
  readonly audit: AuditContext;
}

export interface ExecuteTaskOptions {
  readonly runtime: ComputeRuntime;
  readonly model: ModelRef;
  readonly prompt: string;
  readonly tools?: readonly KernelToolDefinition[];
  readonly task?: AgentTask;
  readonly parentTask?: AgentTask;
  readonly taskOptions?: CreateTaskOptions;
  readonly cwd?: string;
  readonly resolveOptions?: ResolveOptions;
  readonly extraPiExtensions?: readonly ExtensionFactory[];
  /** Automatically release task.resources on exit (default: true). */
  readonly autoExit?: boolean;
}

function extractToolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result && typeof result === "object" && "content" in result) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      return content
        .filter(
          (b): b is { type: "text"; text: string } =>
            Boolean(b) &&
            typeof b === "object" &&
            (b as { type?: string }).type === "text" &&
            typeof (b as { text?: unknown }).text === "string"
        )
        .map((b) => b.text)
        .join("\n");
    }
  }
  return String(result ?? "");
}

/**
 * Core kernel task executor:
 * 1. Resolves CPU via topology/ComputeRuntime (recording route audit).
 * 2. Compiles task subsystems (security, mm, rlimit, signal, hooks) onto an isolated Pi AgentSession.
 * 3. Drives AuditContext from Pi lifecycle events.
 * 4. Enforces timeout / external AbortSignal with cascade cancellation to children.
 * 5. Deterministically disposes Pi session and releases owned resources on EVERY exit path
 *    (including pre-session route/init errors).
 */
export async function executeTask(
  options: ExecuteTaskOptions
): Promise<TaskExecutionResult> {
  const task = options.task ?? createRootTask(options.taskOptions);

  let session: AgentSession | undefined;
  let unsubscribe: (() => void) | undefined;
  let onAbort: (() => void) | undefined;
  let timeoutTimer: NodeJS.Timeout | undefined;
  let modelError: string | null = null;
  let finalState: "completed" | "aborted" | "failed" = "failed";
  let primaryError: unknown = undefined;

  try {
    const resolvedCpu = options.runtime.resolve(options.model, {
      ...options.resolveOptions,
      audit: task.audit,
    });

    const created = await createManagedPiSession({
      runtime: options.runtime,
      model: resolvedCpu.piModel,
      task,
      tools: options.tools,
      cwd: options.cwd,
      extraPiExtensions: options.extraPiExtensions,
    });
    session = created.session;

    onAbort = () => {
      void session?.abort();
    };
    task.stop.abortSignal.addEventListener("abort", onAbort, { once: true });

    if (task.limits.timeoutMs && task.limits.timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        task.stop.raise({
          kind: "timeout",
          reason: `Task timed out after ${task.limits.timeoutMs}ms`,
          source: "rlimit:timeout",
          immediateAbort: true,
        });
      }, task.limits.timeoutMs);
    }

    const activeSession = session;
    const handleEvent = (event: AgentSessionEvent) => {
      switch (event.type) {
        case "turn_start": {
          task.state = "running";
          task.audit.beginTurn(activeSession.messages.length);
          break;
        }
        case "message_end": {
          if (event.message.role === "assistant") {
            const msg = event.message as AssistantMessage;
            if (msg.stopReason === "error" && msg.errorMessage) {
              modelError = msg.errorMessage;
            } else {
              // Clear transient errors once Pi's auto-retry succeeds
              modelError = null;
            }
          }
          break;
        }
        case "tool_execution_start": {
          task.state = "waiting_tool";
          const args =
            event.args && typeof event.args === "object"
              ? (event.args as Record<string, unknown>)
              : {};
          task.audit.beginSyscall(event.toolCallId, event.toolName, args);
          break;
        }
        case "tool_execution_end": {
          task.state = "running";
          task.audit.endSyscall(
            event.toolCallId,
            event.toolName,
            extractToolResultText(event.result),
            event.isError
          );
          break;
        }
        case "turn_end": {
          const msg =
            event.message.role === "assistant"
              ? (event.message as AssistantMessage)
              : undefined;
          const emptyAbortedTurn =
            msg?.stopReason === "aborted" &&
            task.audit.getCurrentToolCount() === 0 &&
            contentText(msg.content).trim() === "";
          task.audit.endTurn({ skip: emptyAbortedTurn });
          break;
        }
      }
    };

    unsubscribe = activeSession.subscribe(handleEvent);
    task.state = "running";

    if (task.stop.isPending) {
      const preStop = task.stop.deliver("before_llm");
      if (preStop) {
        finalState = preStop.kind === "success" ? "completed" : "aborted";
        return {
          taskId: task.id,
          traceId: task.audit.traceId,
          answer: preStop.reason,
          iterations: task.audit.getTurns().length,
          trace: task.audit.getTurns(),
          stoppedBy: preStop.kind,
          resolvedCpu,
          audit: task.audit,
        };
      }
    }

    await activeSession.prompt(options.prompt);

    const stopSignal = task.stop.delivered ?? task.stop.getWinningSignal();
    if (stopSignal) {
      finalState = stopSignal.kind === "success" ? "completed" : "aborted";
      return {
        taskId: task.id,
        traceId: task.audit.traceId,
        answer: stopSignal.reason,
        iterations: task.audit.getTurns().length,
        trace: task.audit.getTurns(),
        stoppedBy: stopSignal.kind,
        resolvedCpu,
        audit: task.audit,
      };
    }

    if (modelError) {
      finalState = "failed";
      throw new Error(modelError);
    }

    finalState = "completed";
    const turns = task.audit.getTurns();
    return {
      taskId: task.id,
      traceId: task.audit.traceId,
      answer: activeSession.getLastAssistantText() ?? "(no response)",
      iterations: turns.length,
      trace: turns,
      stoppedBy: "model",
      resolvedCpu,
      audit: task.audit,
    };
  } catch (err) {
    finalState = "failed";
    primaryError = err;
    throw err;
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (onAbort) {
      task.stop.abortSignal.removeEventListener("abort", onAbort);
    }
    unsubscribe?.();
    session?.dispose();
    if (options.autoExit !== false) {
      try {
        await exitTask(task, finalState, options.parentTask);
      } catch (exitErr) {
        if (primaryError === undefined) {
          throw exitErr;
        }
      }
    }
  }
}
