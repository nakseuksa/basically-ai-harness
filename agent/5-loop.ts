import {
  contentText,
  type Api,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  type AgentSessionEvent,
  type ExtensionFactory,
  type ModelRuntime,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { createModelRuntime, resolveModel } from "./2-model.js";
import {
  createContextTrimExtension,
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
  createToolOutputTruncateExtension,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  MAX_CONTEXT_MESSAGES,
  SYSTEM_PROMPT,
} from "./3-context.js";
import {
  createGuardrailsExtension,
  defaultGuardrails,
  type GuardrailFn,
} from "./4-guardrails.js";

export type ToolEvent = {
  tool: string;
  args: Record<string, unknown>;
  result: string;
  isError?: boolean;
};

export type LoopIteration = {
  index: number;
  outcome: "tool_calls" | "answer";
  toolEvents: ToolEvent[];
  contextSize: number;
  contextTrimmed: boolean;
};

export type LoopResult = {
  answer: string;
  iterations: number;
  trace: LoopIteration[];
  stoppedBy: "model" | "guardrail" | "success";
};

export type LoopOptions = {
  systemPrompt?: string;
  maxContextMessages?: number;
  maxToolOutputChars?: number;
  guardrails?: GuardrailFn;
  afterToolExecution?: (toolName: string) => Promise<ToolEvent | null>;
  modelRuntime?: ModelRuntime;
  cwd?: string;
  extensions?: ExtensionFactory[];
};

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

export async function runLoop(
  model: string | Model<Api>,
  task: string,
  tools: ToolDefinition[],
  options: LoopOptions = {}
): Promise<LoopResult> {
  const cwd = options.cwd ?? process.cwd();
  const modelRuntime = options.modelRuntime ?? (await createModelRuntime());
  const resolvedModel = resolveModel(model, modelRuntime);

  const trace: LoopIteration[] = [];
  let currentToolEvents: ToolEvent[] = [];
  let pendingToolArgs = new Map<string, Record<string, unknown>>();
  let pendingExtraEvents = new Map<string, ToolEvent>();
  let turnContextSize = 0;
  let turnTrimmed = false;
  let guardrailTrip: { reason: string; kind: "guardrail" | "success" } | null = null;
  let modelError: string | null = null;

  // AUD-026：注册在裁剪之后，记录真正发给模型的最终上下文消息条数
  const postContextSizeTracker: ExtensionFactory = (pi) => {
    pi.on("context", (event) => {
      turnContextSize = event.messages.length;
    });
  };

  // AUD-007 & AUD-026：统一三栈管线顺序：
  // 用户扩展（如 Compaction / SQL 门禁 / 脱敏） -> Guardrail -> Truncate -> Trim -> Trace(contextSize)
  const extensionFactories: ExtensionFactory[] = [
    ...(options.extensions ?? []),
    createGuardrailsExtension(
      options.guardrails ?? defaultGuardrails,
      (reason, kind) => {
        guardrailTrip = { reason, kind };
      }
    ),
    createToolOutputTruncateExtension(
      options.maxToolOutputChars ?? DEFAULT_MAX_TOOL_OUTPUT_CHARS
    ),
    createContextTrimExtension(
      options.maxContextMessages ?? MAX_CONTEXT_MESSAGES,
      () => {
        turnTrimmed = true;
      }
    ),
    postContextSizeTracker,
  ];

  if (options.afterToolExecution) {
    const afterTool = options.afterToolExecution;
    extensionFactories.push((pi) => {
      pi.on("tool_result", async (event) => {
        // AUD-014：跳过执行报错或被权限门禁拦截的工具调用，避免误触发后置副作用
        if (event.isError) {
          return undefined;
        }
        const extra = await afterTool(event.toolName);
        if (!extra) return undefined;
        // AUD-014：暂存到 pendingExtraEvents，在 tool_execution_end 紧随主事件之后写入 Trace
        pendingExtraEvents.set(event.toolCallId, extra);
        return {
          content: [
            ...event.content,
            { type: "text", text: `\n[${extra.tool}] ${extra.result}` },
          ],
        };
      });
    });
  }

  const settingsManager = createSettingsManager();
  const sessionManager = createSessionManager(cwd);
  const resourceLoader = await createHarnessResourceLoader({
    cwd,
    systemPrompt: options.systemPrompt ?? SYSTEM_PROMPT,
    settingsManager,
    extensionFactories,
  });

  const { session } = await createAgentSession({
    cwd,
    model: resolvedModel,
    thinkingLevel: "off",
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager,
    noTools: "builtin",
    customTools: tools,
  });

  const handleEvent = (event: AgentSessionEvent) => {
    switch (event.type) {
      case "turn_start": {
        currentToolEvents = [];
        pendingToolArgs = new Map();
        pendingExtraEvents = new Map();
        turnContextSize = session.messages.length;
        turnTrimmed = false;
        break;
      }
      case "message_end": {
        if (event.message.role === "assistant") {
          const msg = event.message as AssistantMessage;
          if (msg.stopReason === "error" && msg.errorMessage) {
            modelError = msg.errorMessage;
          }
        }
        break;
      }
      case "tool_execution_start": {
        const args =
          event.args && typeof event.args === "object"
            ? (event.args as Record<string, unknown>)
            : {};
        pendingToolArgs.set(event.toolCallId, args);
        break;
      }
      case "tool_execution_end": {
        const args = pendingToolArgs.get(event.toolCallId) ?? {};
        pendingToolArgs.delete(event.toolCallId);
        currentToolEvents.push({
          tool: event.toolName,
          args,
          result: extractToolResultText(event.result),
          isError: event.isError,
        });
        const extra = pendingExtraEvents.get(event.toolCallId);
        if (extra) {
          pendingExtraEvents.delete(event.toolCallId);
          currentToolEvents.push(extra);
        }
        break;
      }
      case "turn_end": {
        const msg =
          event.message.role === "assistant"
            ? (event.message as AssistantMessage)
            : undefined;
        const emptyAbortedTurn =
          msg?.stopReason === "aborted" &&
          currentToolEvents.length === 0 &&
          contentText(msg.content).trim() === "";
        if (!emptyAbortedTurn) {
          trace.push({
            index: trace.length + 1,
            outcome: currentToolEvents.length > 0 ? "tool_calls" : "answer",
            toolEvents: [...currentToolEvents],
            contextSize: turnContextSize,
            contextTrimmed: turnTrimmed,
          });
        }
        break;
      }
    }
  };

  const unsubscribe = session.subscribe(handleEvent);
  try {
    await session.prompt(task);

    if (guardrailTrip) {
      const trip = guardrailTrip as { reason: string; kind: "guardrail" | "success" };
      return {
        answer: trip.reason,
        iterations: trace.length,
        trace,
        stoppedBy: trip.kind,
      };
    }

    if (modelError) {
      throw new Error(modelError);
    }

    return {
      answer: session.getLastAssistantText() ?? "(no response)",
      iterations: trace.length,
      trace,
      stoppedBy: "model",
    };
  } finally {
    unsubscribe();
    session.dispose();
  }
}
