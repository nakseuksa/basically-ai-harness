import type { Api, Model } from "@earendil-works/pi-ai";
import type {
  ArchDiagnostic,
  EnvMap,
  ModelCapabilities,
  ModelCost,
  ModelSpec,
  ProviderArch,
  ProviderEndpoint,
  SupplyDeclaration,
} from "../arch/index.js";
import type { AuditContext } from "../audit/index.js";

export interface EffectiveCapabilities extends ModelCapabilities {
  cost: ModelCost;
}

export interface EffectiveQuirks {
  supportsMidSystemMessage: boolean;
  allowKeylessLocal: boolean;
}

export type SupplySource = "explicit" | "catalog" | "wildcard" | "passthrough";

export interface ResolvedCpu {
  readonly canonicalModelId: string;
  readonly providerId: string;
  readonly wireModelId: string;
  readonly isLocal: boolean;
  readonly source: SupplySource;
  readonly priority: number;
  readonly costKnown?: boolean;
  readonly modelSpec: ModelSpec;
  readonly endpoint: ProviderEndpoint | null;
  readonly capabilities: EffectiveCapabilities;
  readonly quirks: EffectiveQuirks;
  readonly diagnostics: readonly ArchDiagnostic[];
  readonly piModel: Model<Api>;
}

export type RoutingPolicy =
  | "priority"
  | "cost-first"
  | "local-first"
  | ((a: ResolvedCpu, b: ResolvedCpu) => number);

export interface RouteFilter {
  readonly minContextWindow?: number;
  readonly requireReasoning?: boolean;
  readonly requireTools?: boolean;
  readonly localOnly?: boolean;
  readonly allowedProviders?: readonly string[];
  readonly excludedProviders?: readonly string[];
}

export interface ResolveOptions {
  readonly env?: EnvMap;
  readonly filter?: RouteFilter;
  readonly policy?: RoutingPolicy;
  readonly allowInactiveFallback?: boolean;
  readonly audit?: AuditContext;
}

export interface ComputeRuntimeOptions {
  readonly env?: EnvMap;
  readonly models?: readonly ModelSpec[];
  readonly providers?: readonly ProviderArch[];
  readonly supplies?: readonly SupplyDeclaration[];
  readonly defaultPolicy?: RoutingPolicy;
  readonly includeBuiltinProviders?: boolean;
}
