import type { ParsedModelRef } from "./types.js";

export function isLocalEndpoint(rawUrl: string): boolean {
  try {
    const { hostname } = new URL(rawUrl);
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Parse a logical model reference, recognizing "provider:modelId" ONLY when the
 * prefix matches a known provider ID (so tags like "llama3.2:latest" or
 * "arcee-ai/trinity-large-preview:free" are preserved intact).
 */
export function parseModelRef(
  ref: string | { readonly model: string; readonly provider?: string },
  knownProviderIds?: ReadonlySet<string>
): ParsedModelRef {
  if (typeof ref !== "string") {
    const provider = ref.provider?.trim();
    const modelId = ref.model.trim();
    return {
      raw: provider ? `${provider}:${modelId}` : modelId,
      explicitProvider: provider || undefined,
      modelId,
    };
  }

  const trimmed = ref.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0 && knownProviderIds) {
    const maybeProvider = trimmed.slice(0, colonIdx);
    const maybeModelId = trimmed.slice(colonIdx + 1);
    if (maybeModelId && knownProviderIds.has(maybeProvider)) {
      return {
        raw: trimmed,
        explicitProvider: maybeProvider,
        modelId: maybeModelId,
      };
    }
  }

  return {
    raw: trimmed,
    modelId: trimmed,
  };
}
