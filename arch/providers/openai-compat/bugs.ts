import { isLocalEndpoint } from "../../generic/endpoint.js";
import type { ArchDiagnostic, ProviderBugCheckContext } from "../../generic/types.js";
import { OPENAI_DEFAULT_BASE_URL } from "./detect.js";

/**
 * Architecture errata / sanity checks (analogous to Linux arch/x86/kernel/cpu/bugs.c).
 */
export function checkOpenAiCompatBugs(
  ctx: ProviderBugCheckContext
): ArchDiagnostic[] {
  const diagnostics: ArchDiagnostic[] = [];
  const openAiBaseUrl = ctx.env.OPENAI_BASE_URL?.trim();
  const openAiApiKey = ctx.env.OPENAI_API_KEY?.trim();

  if (openAiBaseUrl || openAiApiKey) {
    const baseUrl = openAiBaseUrl || OPENAI_DEFAULT_BASE_URL;
    if (!openAiApiKey && !isLocalEndpoint(baseUrl)) {
      diagnostics.push({
        level: "error",
        code: "AUD-024",
        message: `Remote OPENAI_BASE_URL (${baseUrl}) requires OPENAI_API_KEY.`,
      });
    }
  }

  if (
    ctx.wireModelId &&
    ctx.wireModelId.includes("/") &&
    !ctx.isExplicitSupply &&
    ctx.endpoint
  ) {
    diagnostics.push({
      level: "warn",
      code: "ARCH_OPENROUTER_SLUG_ON_OPENAI_COMPAT",
      message: `Model '${ctx.wireModelId}' looks like an OpenRouter slug (provider/model). Set an explicit wire model ID or supply binding for custom OPENAI_BASE_URL (${ctx.endpoint.baseUrl}).`,
    });
  }

  return diagnostics;
}
