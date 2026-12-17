import type { Api, Model, Provider } from "@earendil-works/pi-ai";

export type EnvMap = Record<string, string | undefined>;

export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export type ModelInputModality = "text" | "image";

/**
 * Model-intrinsic hardware capabilities (analogous to Linux boot_cpu_data / TASK_SIZE).
 * Independent of which hosting provider serves the model.
 */
export interface ModelCapabilities {
  contextWindow: number;
  maxTokens: number;
  input: ModelInputModality[];
  reasoning: boolean;
  supportsTools: boolean;
  supportsParallelTools: boolean;
}

export interface ModelQuirks {
  supportsMidSystemMessage: boolean;
}

export interface ModelSpec {
  readonly canonicalId: string;
  readonly displayName: string;
  readonly family: string;
  readonly aliases: readonly string[];
  readonly capabilities: ModelCapabilities;
  readonly defaultCost: ModelCost;
  readonly quirks: ModelQuirks;
}

export interface ProviderEndpoint {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly label: string;
  readonly isLocal: boolean;
}

export interface ProviderQuirks {
  supportsMidSystemMessage: boolean;
  allowKeylessLocal: boolean;
}

export interface SupplyOverrides {
  contextWindow?: number;
  maxTokens?: number;
  cost?: ModelCost;
  baseUrl?: string;
  api?: Api;
}

/**
 * Static M:N supply edge declaring how a Provider serves a canonical Model.
 */
export interface SupplyDeclaration {
  readonly canonicalModelId: string;
  readonly providerId: string;
  readonly wireModelId: string;
  readonly priority: number;
  readonly overrides?: SupplyOverrides;
}

export interface ArchDiagnostic {
  readonly level: "error" | "warn";
  readonly code: string;
  readonly message: string;
}

export interface ParsedModelRef {
  readonly raw: string;
  readonly explicitProvider?: string;
  readonly modelId: string;
}

export type ModelRef =
  | string
  | { readonly model: string; readonly provider?: string }
  | Model<Api>;

export interface ProviderBugCheckContext {
  readonly env: EnvMap;
  readonly endpoint?: ProviderEndpoint | null;
  readonly wireModelId?: string;
  readonly isExplicitSupply?: boolean;
}

export interface ProviderCatalogLookup {
  getProvider(providerId: string): Provider | undefined;
  getModel(providerId: string, modelId: string): Model<Api> | undefined;
}

/**
 * Architecture contract implemented by each provider under arch/providers/<name>/.
 * Providers are mutually independent and have zero upward dependencies.
 */
export interface ProviderArch {
  readonly id: string;
  readonly name: string;
  readonly protocol: Api;
  readonly priority: number;
  readonly quirks: ProviderQuirks;
  readonly supportsWildcard: boolean;
  readonly alwaysActive?: boolean;
  readonly supplies: readonly SupplyDeclaration[];
  detect(env: EnvMap): ProviderEndpoint | null;
  createNativeProvider(env: EnvMap): Provider;
  lookupCatalogModel?(
    wireModelId: string,
    catalog: ProviderCatalogLookup
  ): Model<Api> | undefined;
  buildPiModel?(
    spec: ModelSpec,
    supply: SupplyDeclaration,
    endpoint: ProviderEndpoint | null,
    catalog: ProviderCatalogLookup
  ): Model<Api>;
  checkBugs?(ctx: ProviderBugCheckContext): ArchDiagnostic[];
}
