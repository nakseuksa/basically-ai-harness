import {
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
  createHarnessResourceLoader,
  createSessionManager,
  createSettingsManager,
  SYSTEM_PROMPT,
} from "./3-context.js";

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
};

export type LoopResult = {
  answer: string;
  iterations: number;
  trace: LoopIteration[];
  stoppedBy: "model";
};

export type LoopOptions = {
  systemPrompt?: string;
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
  let turnContextSize = 0;
  let modelError: string | null = null;

  // AUD-026：注册在扩展管线末尾，记录真正发送给模型的最终上下文消息数（位于裁剪/压缩之后）
  const postContextSizeTracker: ExtensionFactory = (pi) => {
    pi.on("context", (event) => {
      turnContextSize = event.messages.length;
    });
  };

  const settingsManager = createSettingsManager();
  const sessionManager = createSessionManager(cwd);
  const resourceLoader = await createHarnessResourceLoader({
    cwd,
    systemPrompt: options.systemPrompt ?? SYSTEM_PROMPT,
    settingsManager,
    extensionFactories: [...(options.extensions ?? []), postContextSizeTracker],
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
        turnContextSize = session.messages.length;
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
        break;
      }
      case "turn_end": {
        trace.push({
          index: trace.length + 1,
          outcome: currentToolEvents.length > 0 ? "tool_calls" : "answer",
          toolEvents: [...currentToolEvents],
          contextSize: turnContextSize,
        });
        break;
      }
    }
  };

  const unsubscribe = session.subscribe(handleEvent);
  try {
    await session.prompt(task);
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
