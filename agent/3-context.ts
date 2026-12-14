import {
  DefaultResourceLoader,
  getAgentDir,
  SessionManager,
  SettingsManager,
  type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

export const SYSTEM_PROMPT = `You are a helpful assistant with access to tools.
Use tools whenever they help you give a more accurate answer.
When you have enough information, respond directly and concisely.`;

export type HarnessResourceLoaderOptions = {
  cwd?: string;
  systemPrompt?: string;
  extensionFactories?: ExtensionFactory[];
  settingsManager?: SettingsManager;
};

/**
 * 构建隔离的 Pi ResourceLoader：
 * 关闭 ~/.pi/agent 本机配置、技能、提示模板、主题与上下文文件自动发现，
 * 确保智能体只收到 Harness 显式传入的 systemPrompt 与扩展。
 *
 * 注意（AUD-035）：Pi SDK 会在最终发送给模型的系统提示词中附带运行期元信息（如当前 cwd），
 * 因此本函数提供的是“阻断本机全局配置污染”的环境隔离，而非严格逐字覆盖整段 system prompt。
 */
export async function createHarnessResourceLoader(
  options: HarnessResourceLoaderOptions = {}
): Promise<DefaultResourceLoader> {
  const cwd = options.cwd ?? process.cwd();
  const systemPrompt = options.systemPrompt ?? SYSTEM_PROMPT;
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

export function createSessionManager(cwd: string = process.cwd()): SessionManager {
  return SessionManager.inMemory(cwd);
}

export function createSettingsManager(): SettingsManager {
  return SettingsManager.inMemory({
    compaction: { enabled: false },
    retry: { enabled: true, maxRetries: 2 },
  });
}
