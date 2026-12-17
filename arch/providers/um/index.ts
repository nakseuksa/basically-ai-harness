import { fauxProvider, type Api, type Model } from "@earendil-works/pi-ai";
import type {
  ProviderArch,
  ProviderEndpoint,
  SupplyDeclaration,
} from "../../generic/types.js";

export type FauxProviderInstance = ReturnType<typeof fauxProvider>;

export interface UmProviderOptions {
  providerId?: string;
  name?: string;
  priority?: number;
  isLocal?: boolean;
  supplies?: readonly SupplyDeclaration[];
  supportsWildcard?: boolean;
}

export interface UmProviderHandle {
  readonly providerId: string;
  readonly arch: ProviderArch;
  readonly faux: FauxProviderInstance;
  getModel(): Model<Api>;
}

/**
 * User-Mode virtual CPU architecture (analogous to Linux arch/um).
 * Wraps Pi AI's deterministic fauxProvider so the kernel and eval suites
 * can execute offline with zero API keys and zero network access.
 */
export function createUmProviderArch(
  options: UmProviderOptions = {}
): UmProviderHandle {
  const providerId = options.providerId ?? "um-faux";
  const faux = fauxProvider({ provider: providerId });
  const priority = options.priority ?? 1;
  const isLocal = options.isLocal ?? true;

  const endpoint: ProviderEndpoint = {
    providerId,
    baseUrl: `um://${providerId}`,
    apiKey: "um-local",
    label: `um:${providerId}`,
    isLocal,
  };

  const baseModel = faux.getModel();

  const arch: ProviderArch = {
    id: providerId,
    name: options.name ?? `User-Mode Virtual Provider (${providerId})`,
    protocol: baseModel.api,
    priority,
    quirks: {
      supportsMidSystemMessage: true,
      allowKeylessLocal: true,
    },
    supportsWildcard: options.supportsWildcard ?? true,
    alwaysActive: true,
    supplies: options.supplies ?? [],
    detect: () => endpoint,
    createNativeProvider: () => faux.provider,
    lookupCatalogModel: (wireModelId, catalog) =>
      catalog.getModel(providerId, wireModelId),
    buildPiModel: (spec, supply) => {
      const m = faux.getModel();
      const contextWindow =
        supply.overrides?.contextWindow !== undefined
          ? Math.min(spec.capabilities.contextWindow, supply.overrides.contextWindow)
          : spec.capabilities.contextWindow;
      const maxTokens =
        supply.overrides?.maxTokens !== undefined
          ? Math.min(spec.capabilities.maxTokens, supply.overrides.maxTokens)
          : spec.capabilities.maxTokens;
      return {
        ...m,
        id: supply.wireModelId,
        name: supply.wireModelId,
        provider: providerId,
        contextWindow,
        maxTokens,
        reasoning: spec.capabilities.reasoning,
        cost: { ...(supply.overrides?.cost ?? spec.defaultCost) },
      };
    },
  };

  return {
    providerId,
    arch,
    faux,
    getModel: () => faux.getModel(),
  };
}
