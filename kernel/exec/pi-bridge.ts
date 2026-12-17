import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { KernelToolDefinition } from "../../drivers/index.js";
import { HOOK_PRIORITY } from "../../lib/index.js";
import { DEFAULT_SYSTEM_PROMPT } from "../../mm/index.js";
import type { Capability, SyscallContentBlock } from "../../security/index.js";
import type { ComputeRuntime } from "../../topology/index.js";
import {
  combineLimitRules,
  evaluateResourceLimits,
} from "../task/rlimit.js";
import type { AgentTask } from "../task/task.js";

export interface IsolatedResourceLoaderOptions {
  readonly cwd?: string;
  readonly systemPrompt?: string;
  readonly extensionFactories?: ExtensionFactory[];
  readonly settingsManager?: SettingsManager;
}

export function createSessionManager(
  cwd: string = process.cwd()
): SessionManager {
  return SessionManager.inMemory(cwd);
}

export function createSettingsManager(): SettingsManager {
  return SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: true, maxRetries: 2 },
  });
}

function safeCloneInput<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch {
    if (value && typeof value === "object") {
      return (Array.isArray(value) ? [...value] : { ...value }) as T;
    }
    return value;
  }
}

/**
 * Build an isolated Pi ResourceLoader blocking ~/.pi/agent global extensions,
 * skills, prompts, themes, and context files (AUD-035).
 */
export async function createIsolatedResourceLoader(
  options: IsolatedResourceLoaderOptions = {}
): Promise<DefaultResourceLoader> {
  const cwd = options.cwd ?? process.cwd();
  const systemPrompt = options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  const settingsManager = options.settingsManager ?? createSettingsManager();

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: getAgentDir(),
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPromptOverride: () => systemPrompt,
    appendSystemPromptOverride: () => [],
    extensionFactories: options.extensionFactories ?? [],
  });

  await loader.reload();
  return loader;
}

/**
 * Compile an AgentTask's orthogonal subsystems (security, mm, rlimit, signal, audit)
 * and user hooks into a single fail-closed, priority-ordered Pi ExtensionFactory.
 *
 * Security invariants:
 * - SecurityGate entry & exit boundaries are kernel-mandatory and cannot be preempted,
 *   short-circuited, or failed open by user hooks (regardless of user hook priority).
 * - User syscall_entry hooks receive cloned inputs and cannot modify executed tool args
 *   or bypass checks with stolen/modify verdicts.
 * - User syscall_exit hooks are error-isolated so throwing hooks never cause Pi's
 *   ExtensionRunner.emitToolResult to revert to raw unredacted content; user-modified
 *   content is re-passed through SecurityGate redactors and MM truncation.
 * - context hook failures never bypass before_llm StopControl delivery.
 */
export function compileTaskToPiExtension(
  task: AgentTask,
  tools: readonly KernelToolDefinition[]
): ExtensionFactory {
  const toolCapMap = new Map<string, readonly Capability[]>();
  for (const tool of tools) {
    if (tool.requiredCapabilities) {
      toolCapMap.set(tool.name, tool.requiredCapabilities);
    }
  }

  let completedIterations = 0;
  let consecutiveToolErrors = 0;

  const limitChecker = combineLimitRules(
    (usage) => evaluateResourceLimits(task.limits, usage),
    ...task.extraLimitRules
  );

  const evaluateLimitsAndRaise = (messages: readonly AgentMessage[]) => {
    const res = limitChecker({
      iterations: completedIterations,
      messages,
      consecutiveToolErrors,
    });
    if (!res.ok) {
      task.stop.raise({
        kind: res.kind,
        reason: res.reason,
        source: "rlimit",
      });
    }
  };

  // Dedicated user chains for syscall boundaries (security runs outside user preemption)
  const userHooks = task.hooks.clone();

  // Context & turn_end chain preserves exact priority ladder:
  // MM_COMPACT (-150) < RLIMIT (-100) < MM_TRIM (100) < USER (150) < AUDIT (200)
  const lifecycleChain = task.hooks.clone();

  let rlimitEvaluatedThisContext = false;
  let trimAppliedThisContext = false;
  let lastSafeContextMessages: AgentMessage[] | null = null;
  let lastContextModified = false;

  lifecycleChain.register({
    point: "context",
    priority: HOOK_PRIORITY.MM_COMPACT,
    name: "kernel:mm-compact",
    owner: "kernel",
    handler: async (payload) => {
      const out = await task.reclaim.runPhase(
        "compact",
        payload.messages,
        task.audit
      );
      if (out.changed) {
        lastSafeContextMessages = out.messages;
        lastContextModified = true;
        return { verdict: "modify", payload: { messages: out.messages } };
      }
      return { verdict: "accept" };
    },
  });

  lifecycleChain.register({
    point: "context",
    priority: HOOK_PRIORITY.RLIMIT,
    name: "kernel:rlimit-context",
    owner: "kernel",
    handler: (payload) => {
      rlimitEvaluatedThisContext = true;
      evaluateLimitsAndRaise(payload.messages);
      return { verdict: "accept" };
    },
  });

  lifecycleChain.register({
    point: "context",
    priority: HOOK_PRIORITY.MM_TRIM,
    name: "kernel:mm-trim",
    owner: "kernel",
    handler: async (payload) => {
      trimAppliedThisContext = true;
      const out = await task.reclaim.runPhase(
        "trim",
        payload.messages,
        task.audit
      );
      if (out.changed) {
        lastSafeContextMessages = out.messages;
        lastContextModified = true;
        return { verdict: "modify", payload: { messages: out.messages } };
      }
      return { verdict: "accept" };
    },
  });

  lifecycleChain.register({
    point: "context",
    priority: HOOK_PRIORITY.AUDIT,
    name: "kernel:audit-context-size",
    owner: "kernel",
    handler: (payload) => {
      task.mm.recordResidentSize(payload.messages.length);
      task.audit.setContextSize(payload.messages.length);
      return { verdict: "accept" };
    },
  });

  const applyKernelExitGuards = (
    toolName: string,
    toolCallId: string,
    content: readonly SyscallContentBlock[],
    isError: boolean
  ): { content: readonly SyscallContentBlock[]; modified: boolean } => {
    try {
      let current = content;
      let modified = false;

      const filtered = task.security.filterExit({
        toolName,
        toolCallId,
        content: current,
        isError,
      });
      if (filtered.modified) {
        current = filtered.content;
        modified = true;
      }

      const truncated = task.reclaim.truncateOutput(current, task.audit);
      if (truncated.changed) {
        current = truncated.content;
        modified = true;
      }

      return { content: current, modified };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      task.audit.recordSecurity({
        decision: "redact",
        toolName,
        reason: `Fail-closed redaction triggered after security/mm exit error: ${msg}`,
      });
      return {
        content: [
          {
            type: "text",
            text: "[Tool output redacted due to security policy error]",
          },
        ],
        modified: true,
      };
    }
  };

  return (pi) => {
    pi.on("tool_call", async (event) => {
      const requiredCapabilities = toolCapMap.get(event.toolName);

      // 1. Mandatory kernel security boundary — always runs first, cannot be preempted
      try {
        const decision = task.security.checkEntry({
          toolName: event.toolName,
          input: event.input,
          requiredCapabilities,
        });
        if (!decision.allow) {
          return { block: true, reason: decision.reason };
        }
      } catch (err) {
        const reason = `Security gate error (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`;
        task.audit.recordSecurity({
          decision: "deny",
          toolName: event.toolName,
          reason,
        });
        return { block: true, reason };
      }

      // 2. User/module syscall_entry hooks receive cloned input so post-gate mutation is impossible
      try {
        const outcome = await userHooks.run(
          "syscall_entry",
          {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            input: safeCloneInput(event.input),
            requiredCapabilities,
          },
          { task }
        );
        if (outcome.verdict === "drop") {
          return { block: true, reason: outcome.reason };
        }
        if (outcome.verdict === "stolen") {
          return {
            block: true,
            reason: `Tool call intercepted by hook "${
              outcome.stolenBy ?? "unknown"
            }" (stolen verdict blocks execution at kernel boundary).`,
          };
        }
        if (outcome.modified) {
          return {
            block: true,
            reason:
              "Security violation: syscall_entry hooks cannot modify tool arguments at the Pi boundary (fail-closed).",
          };
        }
      } catch (err) {
        const reason = `syscall_entry hook error (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`;
        task.audit.recordSecurity({
          decision: "deny",
          toolName: event.toolName,
          reason,
        });
        return { block: true, reason };
      }

      return undefined;
    });

    pi.on("tool_result", async (event) => {
      if (event.isError) {
        consecutiveToolErrors += 1;
      } else {
        consecutiveToolErrors = 0;
      }

      const rawContent = event.content as unknown as readonly SyscallContentBlock[];

      // 1. Mandatory kernel security redaction + MM truncation run unconditionally first
      const baseGuarded = applyKernelExitGuards(
        event.toolName,
        event.toolCallId,
        rawContent,
        event.isError
      );
      let safeContent = baseGuarded.content;
      let modified = baseGuarded.modified;

      // 2. Isolated user/audit syscall_exit hooks — throwing hooks NEVER leak raw content
      try {
        const outcome = await userHooks.run(
          "syscall_exit",
          {
            toolCallId: event.toolCallId,
            toolName: event.toolName,
            content: safeContent,
            isError: event.isError,
          },
          { task }
        );

        if (outcome.verdict === "drop") {
          safeContent = [
            {
              type: "text",
              text: `[Tool output suppressed: ${outcome.reason}]`,
            },
          ];
          modified = true;
        } else if (outcome.verdict === "stolen") {
          const replacementBlocks = Array.isArray(outcome.result)
            ? (outcome.result as readonly SyscallContentBlock[])
            : [
                {
                  type: "text",
                  text: `[Tool output intercepted by "${
                    outcome.stolenBy ?? "hook"
                  }"]`,
                },
              ];
          const reGuarded = applyKernelExitGuards(
            event.toolName,
            event.toolCallId,
            replacementBlocks,
            event.isError
          );
          safeContent = reGuarded.content;
          modified = true;
        } else if (outcome.modified) {
          // Re-apply kernel redactors + truncation to any content appended/rewritten by user hooks
          const reGuarded = applyKernelExitGuards(
            event.toolName,
            event.toolCallId,
            outcome.payload.content,
            event.isError
          );
          safeContent = reGuarded.content;
          modified = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        task.audit.recordSecurity({
          decision: "redact",
          toolName: event.toolName,
          reason: `Isolated syscall_exit hook failure (preserved redacted output): ${msg}`,
        });
      }

      if (modified) {
        return {
          content: [...safeContent] as unknown as typeof event.content,
        };
      }
      return undefined;
    });

    pi.on("context", async (event, ctx) => {
      rlimitEvaluatedThisContext = false;
      trimAppliedThisContext = false;
      lastSafeContextMessages = event.messages;
      lastContextModified = false;

      let finalMessages = event.messages;
      let modified = false;

      try {
        const outcome = await lifecycleChain.run(
          "context",
          { messages: event.messages },
          { task }
        );
        if (outcome.modified) {
          finalMessages = outcome.payload.messages;
          modified = true;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        task.audit.recordSecurity({
          decision: "deny",
          toolName: "context",
          reason: `Isolated context hook failure: ${msg}`,
        });
        finalMessages = lastSafeContextMessages ?? event.messages;
        modified = lastContextModified;

        if (!rlimitEvaluatedThisContext) {
          evaluateLimitsAndRaise(finalMessages);
        }
        if (!trimAppliedThisContext) {
          const trimmed = await task.reclaim.runPhase(
            "trim",
            finalMessages,
            task.audit
          );
          if (trimmed.changed) {
            finalMessages = trimmed.messages;
            modified = true;
          }
        }
        task.mm.recordResidentSize(finalMessages.length);
        task.audit.setContextSize(finalMessages.length);
      }

      const stop = task.stop.deliver("before_llm");
      if (stop) {
        ctx.abort();
        return undefined;
      }
      if (modified) {
        return { messages: finalMessages };
      }
      return undefined;
    });

    pi.on("turn_end", async (event, ctx) => {
      completedIterations += 1;
      evaluateLimitsAndRaise(event.context.contextMessages);

      try {
        await userHooks.run(
          "turn_end",
          {
            messages: event.context.contextMessages,
            toolResultCount: event.toolResults.length,
          },
          { task }
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        task.audit.recordSecurity({
          decision: "deny",
          toolName: "turn_end",
          reason: `Isolated turn_end hook failure: ${msg}`,
        });
      }

      // AUD-006: StopControl suppresses budget guardrails when hasToolCalls === false
      const stop = task.stop.deliver("turn_end", {
        hasToolCalls: event.toolResults.length > 0,
      });
      if (stop) {
        ctx.abort();
      }
    });
  };
}

export interface ManagedSessionOptions {
  readonly runtime: ComputeRuntime;
  readonly model: Model<Api>;
  readonly task: AgentTask;
  readonly tools?: readonly KernelToolDefinition[];
  readonly cwd?: string;
  readonly extraPiExtensions?: readonly ExtensionFactory[];
}

export async function createManagedPiSession(
  options: ManagedSessionOptions
): Promise<{ session: AgentSession }> {
  const cwd = options.cwd ?? process.cwd();
  const tools = [...(options.tools ?? [])];
  const settingsManager = createSettingsManager();
  const sessionManager = createSessionManager(cwd);

  const extensionFactories: ExtensionFactory[] = [
    ...(options.extraPiExtensions ?? []),
    compileTaskToPiExtension(options.task, tools),
  ];

  const resourceLoader = await createIsolatedResourceLoader({
    cwd,
    systemPrompt: options.task.mm.systemPrompt,
    settingsManager,
    extensionFactories,
  });

  return createAgentSession({
    cwd,
    model: options.model,
    thinkingLevel: "off",
    modelRuntime: options.runtime.piRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: "builtin",
    customTools: tools,
  });
}
