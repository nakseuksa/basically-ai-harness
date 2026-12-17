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
import type { SyscallContentBlock } from "../../security/index.js";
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
 * and user hooks into a single priority-ordered Pi ExtensionFactory.
 */
export function compileTaskToPiExtension(
  task: AgentTask,
  tools: readonly KernelToolDefinition[]
): ExtensionFactory {
  const toolCapMap = new Map<string, readonly import("../../security/index.js").Capability[]>();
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

  // Clone so installing per-run kernel hooks doesn't mutate caller's reusable hook chain
  const chain = task.hooks.clone();

  // 1. Security Gate @ PRI_SECURITY (-200)
  chain.register({
    point: "syscall_entry",
    priority: HOOK_PRIORITY.SECURITY,
    name: "kernel:security-entry",
    owner: "kernel",
    handler: (payload) => {
      const decision = task.security.checkEntry({
        toolName: payload.toolName,
        input: payload.input,
        requiredCapabilities:
          payload.requiredCapabilities ?? toolCapMap.get(payload.toolName),
      });
      if (!decision.allow) {
        return { verdict: "drop", reason: decision.reason };
      }
      return { verdict: "accept" };
    },
  });

  chain.register({
    point: "syscall_exit",
    priority: HOOK_PRIORITY.SECURITY,
    name: "kernel:security-exit",
    owner: "kernel",
    handler: (payload) => {
      const filtered = task.security.filterExit({
        toolName: payload.toolName,
        toolCallId: payload.toolCallId,
        content: payload.content,
        isError: payload.isError,
      });
      if (filtered.modified) {
        return {
          verdict: "modify",
          payload: { ...payload, content: filtered.content },
        };
      }
      return { verdict: "accept" };
    },
  });

  // 2. MM Compaction @ PRI_MM_COMPACT (-150) — runs BEFORE Rlimit so compaction can prevent tripping maxMessages
  chain.register({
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
        return { verdict: "modify", payload: { messages: out.messages } };
      }
      return { verdict: "accept" };
    },
  });

  // 3. Resource Limits @ PRI_RLIMIT (-100) — runs STRICTLY BEFORE MM Trim (AUD-007)
  chain.register({
    point: "syscall_exit",
    priority: HOOK_PRIORITY.RLIMIT,
    name: "kernel:rlimit-tool-errors",
    owner: "kernel",
    handler: (payload) => {
      if (payload.isError) {
        consecutiveToolErrors += 1;
      } else {
        consecutiveToolErrors = 0;
      }
      return { verdict: "accept" };
    },
  });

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

  chain.register({
    point: "context",
    priority: HOOK_PRIORITY.RLIMIT,
    name: "kernel:rlimit-context",
    owner: "kernel",
    handler: (payload) => {
      evaluateLimitsAndRaise(payload.messages);
      return { verdict: "accept" };
    },
  });

  chain.register({
    point: "turn_end",
    priority: HOOK_PRIORITY.RLIMIT,
    name: "kernel:rlimit-turn-end",
    owner: "kernel",
    handler: (payload) => {
      completedIterations += 1;
      evaluateLimitsAndRaise(payload.messages);
      return { verdict: "accept" };
    },
  });

  // 4. MM Tool Output Truncation @ PRI_MM_TRUNCATE (0) — runs AFTER Security redactors
  chain.register({
    point: "syscall_exit",
    priority: HOOK_PRIORITY.MM_TRUNCATE,
    name: "kernel:mm-truncate",
    owner: "kernel",
    handler: (payload) => {
      const truncated = task.reclaim.truncateOutput(payload.content, task.audit);
      if (truncated.changed) {
        return {
          verdict: "modify",
          payload: { ...payload, content: truncated.content },
        };
      }
      return { verdict: "accept" };
    },
  });

  // 5. MM Sliding Window Trim @ PRI_MM_TRIM (100) — runs AFTER Rlimit
  chain.register({
    point: "context",
    priority: HOOK_PRIORITY.MM_TRIM,
    name: "kernel:mm-trim",
    owner: "kernel",
    handler: async (payload) => {
      const out = await task.reclaim.runPhase(
        "trim",
        payload.messages,
        task.audit
      );
      if (out.changed) {
        return { verdict: "modify", payload: { messages: out.messages } };
      }
      return { verdict: "accept" };
    },
  });

  // 6. Audit Resident Context Size @ PRI_AUDIT (200) — records final count sent to LLM (AUD-026)
  chain.register({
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

  return (pi) => {
    pi.on("tool_call", async (event) => {
      const outcome = await chain.run(
        "syscall_entry",
        {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          input: event.input,
          requiredCapabilities: toolCapMap.get(event.toolName),
        },
        { task }
      );
      if (outcome.verdict === "drop") {
        return { block: true, reason: outcome.reason };
      }
      return undefined;
    });

    pi.on("tool_result", async (event) => {
      const outcome = await chain.run(
        "syscall_exit",
        {
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          content: event.content as unknown as readonly SyscallContentBlock[],
          isError: event.isError,
        },
        { task }
      );
      if (outcome.modified) {
        return {
          content: [...outcome.payload.content] as unknown as typeof event.content,
        };
      }
      return undefined;
    });

    pi.on("context", async (event, ctx) => {
      const outcome = await chain.run(
        "context",
        { messages: event.messages },
        { task }
      );
      const stop = task.stop.deliver("before_llm");
      if (stop) {
        ctx.abort();
        return undefined;
      }
      if (outcome.modified) {
        return { messages: outcome.payload.messages };
      }
      return undefined;
    });

    pi.on("turn_end", async (event, ctx) => {
      await chain.run(
        "turn_end",
        {
          messages: event.context.contextMessages,
          toolResultCount: event.toolResults.length,
        },
        { task }
      );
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
