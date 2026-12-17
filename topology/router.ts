import type { Api, Model } from "@earendil-works/pi-ai";
import {
  buildOpenAiCompatPiModel,
  isLocalEndpoint,
  OPENROUTER_BASE_URL,
  OPENROUTER_PROVIDER_ID,
  parseModelRef,
  type ArchDiagnostic,
  type EnvMap,
  type ModelRef,
  type ModelRegistry,
  type ProviderArch,
  type ProviderCatalogLookup,
  type ProviderEndpoint,
  type SupplyDeclaration,
} from "../arch/index.js";
import { KernelError } from "../lib/errno.js";
import { mergeCapabilities, mergeQuirks } from "./capabilities.js";
import type { SupplyRegistry } from "./supply-registry.js";
import type {
  ResolvedCpu,
  ResolveOptions,
  RouteFilter,
  RoutingPolicy,
  SupplySource,
} from "./types.js";

function isPiModelObject(ref: ModelRef): ref is Model<Api> {
  return (
    typeof ref === "object" &&
    ref !== null &&
    "api" in ref &&
    "provider" in ref &&
    "id" in ref
  );
}

const SOURCE_RANK: Record<SupplySource, number> = {
  passthrough: 0,
  explicit: 1,
  catalog: 2,
  wildcard: 3,
};

function matchesFilter(candidate: ResolvedCpu, filter?: RouteFilter): boolean {
  if (!filter) return true;
  if (
    filter.minContextWindow !== undefined &&
    candidate.capabilities.contextWindow < filter.minContextWindow
  ) {
    return false;
  }
  if (filter.requireReasoning && !candidate.capabilities.reasoning) {
    return false;
  }
  if (filter.requireTools && !candidate.capabilities.supportsTools) {
    return false;
  }
  if (filter.localOnly && !candidate.isLocal) {
    return false;
  }
  if (
    filter.allowedProviders &&
    !filter.allowedProviders.includes(candidate.providerId)
  ) {
    return false;
  }
  if (
    filter.excludedProviders &&
    filter.excludedProviders.includes(candidate.providerId)
  ) {
    return false;
  }
  return true;
}

function compareByPriority(a: ResolvedCpu, b: ResolvedCpu): number {
  return (
    SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
    a.priority - b.priority ||
    a.providerId.localeCompare(b.providerId)
  );
}

function compareCandidates(
  a: ResolvedCpu,
  b: ResolvedCpu,
  policy: RoutingPolicy
): number {
  if (typeof policy === "function") {
    return policy(a, b);
  }
  if (policy === "cost-first") {
    const costA = a.capabilities.cost.input + a.capabilities.cost.output;
    const costB = b.capabilities.cost.input + b.capabilities.cost.output;
    return costA - costB || compareByPriority(a, b);
  }
  if (policy === "local-first") {
    if (a.isLocal !== b.isLocal) {
      return a.isLocal ? -1 : 1;
    }
    return compareByPriority(a, b);
  }
  return compareByPriority(a, b);
}

/**
 * Multi-source M:N router matching logical ModelSpecs against active ProviderArches
 * via SupplyRegistry, merging effective capabilities/quirks, running checkBugs(),
 * and ranking candidates by RoutingPolicy.
 */
export class TopologyRouter {
  constructor(
    private readonly models: ModelRegistry,
    private readonly providers: ReadonlyMap<string, ProviderArch>,
    private readonly supplies: SupplyRegistry,
    private readonly catalog: ProviderCatalogLookup,
    private readonly defaultPolicy: RoutingPolicy = "priority"
  ) {}

  resolveEndpoint(env: EnvMap = process.env): ProviderEndpoint {
    const ordered = [...this.providers.values()]
      .filter((p) => !p.alwaysActive)
      .sort((a, b) => a.priority - b.priority);

    for (const provider of ordered) {
      const detected = provider.detect(env);
      if (detected) {
        return detected;
      }
    }

    throw new KernelError(
      "ENOENT",
      "未检测到可用模型密钥。请在 .env 中配置 OPENAI_BASE_URL / OPENAI_API_KEY 或 OPENROUTER_API_KEY。"
    );
  }

  resolveCandidates(ref: ModelRef, options: ResolveOptions = {}): ResolvedCpu[] {
    const env = options.env ?? process.env;
    const policy = options.policy ?? this.defaultPolicy;

    // Passthrough for already-constructed Pi Model objects (e.g., faux.getModel())
    if (isPiModelObject(ref)) {
      const spec = this.models.resolve(ref.id);
      const arch = this.providers.get(ref.provider);
      const isLocal =
        arch?.alwaysActive === true ||
        (ref.baseUrl ? isLocalEndpoint(ref.baseUrl) : false);
      const resolved: ResolvedCpu = {
        canonicalModelId: spec.canonicalId,
        providerId: ref.provider,
        wireModelId: ref.id,
        isLocal,
        source: "passthrough",
        priority: arch?.priority ?? 0,
        modelSpec: spec,
        endpoint: arch ? arch.detect(env) : null,
        capabilities: {
          contextWindow: ref.contextWindow,
          maxTokens: ref.maxTokens,
          input: [...ref.input] as ("text" | "image")[],
          reasoning: ref.reasoning,
          supportsTools: spec.capabilities.supportsTools,
          supportsParallelTools: spec.capabilities.supportsParallelTools,
          cost: { ...ref.cost },
        },
        quirks: arch
          ? mergeQuirks(spec, arch)
          : {
              supportsMidSystemMessage: spec.quirks.supportsMidSystemMessage,
              allowKeylessLocal: isLocal,
            },
        diagnostics: [],
        piModel: ref,
      };
      return matchesFilter(resolved, options.filter) ? [resolved] : [];
    }

    const knownProviderIds = new Set<string>(this.providers.keys());
    const parsed = parseModelRef(ref, knownProviderIds);

    // Determine eligible provider list
    let providerPool: Array<{ arch: ProviderArch; endpoint: ProviderEndpoint | null }>;
    if (parsed.explicitProvider) {
      const arch = this.providers.get(parsed.explicitProvider);
      if (!arch) {
        const catalogHit = this.catalog.getModel(
          parsed.explicitProvider,
          parsed.modelId
        );
        if (catalogHit) {
          return this.resolveCandidates(catalogHit, options);
        }
        throw new KernelError(
          "ENOENT",
          `Unknown provider "${parsed.explicitProvider}" in model reference "${parsed.raw}".`
        );
      }
      const endpoint = arch.detect(env);
      providerPool = [{ arch, endpoint }];
    } else {
      const active: Array<{ arch: ProviderArch; endpoint: ProviderEndpoint | null }> = [];
      for (const arch of [...this.providers.values()].sort(
        (a, b) => a.priority - b.priority
      )) {
        const endpoint = arch.detect(env);
        if (endpoint || arch.alwaysActive) {
          active.push({ arch, endpoint });
        }
      }

      if (active.length > 0) {
        providerPool = active;
      } else if (options.allowInactiveFallback !== false) {
        const fallback = this.providers.get(OPENROUTER_PROVIDER_ID);
        providerPool = fallback ? [{ arch: fallback, endpoint: null }] : [];
      } else {
        providerPool = [];
      }
    }

    const candidates: ResolvedCpu[] = [];

    for (const { arch, endpoint } of providerPool) {
      // Check canonical lookup first, then wire-id reverse lookup on this provider
      let spec = this.models.find(parsed.modelId);
      let explicitSupply = spec
        ? this.supplies.findSupply(spec.canonicalId, arch.id)
        : undefined;

      if (!explicitSupply) {
        const reverseSupply = this.supplies.findByWireModelId(
          arch.id,
          parsed.modelId
        );
        if (reverseSupply) {
          explicitSupply = reverseSupply;
          spec = this.models.resolve(reverseSupply.canonicalModelId);
        }
      }

      const resolvedSpec = spec ?? this.models.resolve(parsed.modelId);
      let source: SupplySource | null = null;
      let supply: SupplyDeclaration | null = null;
      let catalogModel: Model<Api> | undefined;

      if (explicitSupply) {
        source = "explicit";
        supply = explicitSupply;
      } else {
        catalogModel = arch.lookupCatalogModel?.(parsed.modelId, this.catalog);
        if (catalogModel) {
          source = "catalog";
          supply = {
            canonicalModelId: resolvedSpec.canonicalId,
            providerId: arch.id,
            wireModelId: catalogModel.id,
            priority: arch.priority,
            overrides: {
              contextWindow: catalogModel.contextWindow,
              maxTokens: catalogModel.maxTokens,
              cost: catalogModel.cost,
              baseUrl: catalogModel.baseUrl,
            },
          };
        } else if (arch.supportsWildcard) {
          source = "wildcard";
          supply = {
            canonicalModelId: resolvedSpec.canonicalId,
            providerId: arch.id,
            wireModelId: parsed.modelId,
            priority: arch.priority + 100,
          };
        }
      }

      if (!source || !supply) {
        continue;
      }

      const diagnostics: ArchDiagnostic[] =
        arch.checkBugs?.({
          env,
          endpoint,
          wireModelId: supply.wireModelId,
          isExplicitSupply: source === "explicit",
        }) ?? [];

      const fatal = diagnostics.find((d) => d.level === "error");
      if (fatal) {
        throw new KernelError("EINVAL", `[${fatal.code}] ${fatal.message}`);
      }

      const piModel =
        catalogModel ??
        (arch.buildPiModel
          ? arch.buildPiModel(resolvedSpec, supply, endpoint, this.catalog)
          : buildOpenAiCompatPiModel(
              resolvedSpec,
              supply.wireModelId,
              arch.id,
              endpoint?.baseUrl ?? OPENROUTER_BASE_URL,
              supply.overrides
            ));

      const capabilities = mergeCapabilities(resolvedSpec, supply.overrides);
      const quirks = mergeQuirks(resolvedSpec, arch);

      const candidate: ResolvedCpu = {
        canonicalModelId: resolvedSpec.canonicalId,
        providerId: arch.id,
        wireModelId: supply.wireModelId,
        isLocal: endpoint?.isLocal ?? arch.alwaysActive ?? false,
        source,
        priority: supply.priority,
        modelSpec: resolvedSpec,
        endpoint,
        capabilities,
        quirks,
        diagnostics,
        piModel,
      };

      if (matchesFilter(candidate, options.filter)) {
        candidates.push(candidate);
      }
    }

    candidates.sort((a, b) => compareCandidates(a, b, policy));
    return candidates;
  }

  resolve(ref: ModelRef, options: ResolveOptions = {}): ResolvedCpu {
    const candidates = this.resolveCandidates(ref, options);
    if (candidates.length === 0) {
      const label =
        typeof ref === "string"
          ? ref
          : isPiModelObject(ref)
          ? `${ref.provider}/${ref.id}`
          : ref.provider
          ? `${ref.provider}:${ref.model}`
          : ref.model;
      throw new KernelError(
        "ENOENT",
        `No active provider can supply model "${label}" matching the requested routing constraints.`
      );
    }

    const selected = candidates[0]!;
    options.audit?.recordRoute({
      requestedRef:
        typeof ref === "string"
          ? ref
          : isPiModelObject(ref)
          ? `${ref.provider}/${ref.id}`
          : ref.provider
          ? `${ref.provider}:${ref.model}`
          : ref.model,
      canonicalModelId: selected.canonicalModelId,
      providerId: selected.providerId,
      wireModelId: selected.wireModelId,
      warningCount: selected.diagnostics.filter((d) => d.level === "warn").length,
    });
    return selected;
  }
}
