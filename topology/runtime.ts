import {
  contentText,
  InMemoryCredentialStore,
  type AssistantMessage,
  type Context,
  type ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  ModelRegistry,
  openaiCompatProviderArch,
  openrouterProviderArch,
  type EnvMap,
  type ModelRef,
  type ModelSpec,
  type ProviderArch,
  type ProviderEndpoint,
  type SupplyDeclaration,
} from "../arch/index.js";
import { KernelError } from "../lib/errno.js";
import { TopologyRouter } from "./router.js";
import { SupplyRegistry } from "./supply-registry.js";
import type {
  ComputeRuntimeOptions,
  ResolvedCpu,
  ResolveOptions,
  RoutingPolicy,
} from "./types.js";

/**
 * Unified compute runtime (analogous to Linux setup_arch() runtime state + CPU topology).
 * Holds a single Pi ModelRuntime (which implements Models), serving both Agent sessions
 * and single-turn Eval invocations from one unified M:N registry and router.
 */
export class ComputeRuntime {
  readonly models: ModelRegistry;
  readonly supplies: SupplyRegistry;
  readonly router: TopologyRouter;
  readonly piRuntime: ModelRuntime;

  private readonly env: EnvMap;
  private readonly providers = new Map<string, ProviderArch>();

  private constructor(
    piRuntime: ModelRuntime,
    env: EnvMap,
    models: ModelRegistry,
    supplies: SupplyRegistry,
    defaultPolicy: RoutingPolicy
  ) {
    this.piRuntime = piRuntime;
    this.env = env;
    this.models = models;
    this.supplies = supplies;
    this.router = new TopologyRouter(
      this.models,
      this.providers,
      this.supplies,
      this.piRuntime,
      defaultPolicy
    );
  }

  static async create(
    options: ComputeRuntimeOptions = {}
  ): Promise<ComputeRuntime> {
    const env = options.env ?? process.env;
    const piRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });

    const models = new ModelRegistry();
    if (options.models) {
      for (const spec of options.models) {
        models.register(spec);
      }
    }

    const supplies = new SupplyRegistry();
    const runtime = new ComputeRuntime(
      piRuntime,
      env,
      models,
      supplies,
      options.defaultPolicy ?? "priority"
    );

    if (options.includeBuiltinProviders !== false) {
      runtime.registerProvider(openaiCompatProviderArch);
      runtime.registerProvider(openrouterProviderArch);
    }

    if (options.providers) {
      for (const provider of options.providers) {
        runtime.registerProvider(provider);
      }
    }

    if (options.supplies) {
      supplies.registerAll(options.supplies);
    }

    return runtime;
  }

  registerModel(spec: ModelSpec): void {
    this.models.register(spec);
  }

  registerProvider(arch: ProviderArch): void {
    this.providers.set(arch.id, arch);
    this.supplies.registerAll(arch.supplies);
    // Preserve Pi's builtin openrouter provider if already present with its catalog
    if (!this.piRuntime.getProvider(arch.id) || arch.id !== openrouterProviderArch.id) {
      this.piRuntime.registerNativeProvider(arch.createNativeProvider(this.env));
    }
  }

  registerSupply(supply: SupplyDeclaration): void {
    this.supplies.register(supply);
  }

  getProvider(providerId: string): ProviderArch | undefined {
    return this.providers.get(providerId);
  }

  listProviders(): readonly ProviderArch[] {
    return [...this.providers.values()];
  }

  resolveEndpoint(env: EnvMap = this.env): ProviderEndpoint {
    return this.router.resolveEndpoint(env);
  }

  resolveCandidates(ref: ModelRef, options: ResolveOptions = {}): ResolvedCpu[] {
    return this.router.resolveCandidates(ref, {
      ...options,
      env: options.env ?? this.env,
    });
  }

  resolve(ref: ModelRef, options: ResolveOptions = {}): ResolvedCpu {
    return this.router.resolve(ref, {
      ...options,
      env: options.env ?? this.env,
    });
  }

  async completeSimple(
    ref: ModelRef,
    context: Context,
    options?: ModelsSimpleStreamOptions & { resolveOptions?: ResolveOptions }
  ): Promise<{ message: AssistantMessage; text: string; resolved: ResolvedCpu }> {
    const resolved = this.resolve(ref, options?.resolveOptions);
    const response = await this.piRuntime.completeSimple(
      resolved.piModel,
      context,
      options
    );
    if (response.stopReason === "error") {
      throw new KernelError(
        "EAGAIN",
        response.errorMessage ?? `Model call failed for ${resolved.providerId}/${resolved.wireModelId}`
      );
    }
    return {
      message: response,
      text: contentText(response.content).trim(),
      resolved,
    };
  }
}

export async function setupTopology(
  options: ComputeRuntimeOptions = {}
): Promise<ComputeRuntime> {
  return ComputeRuntime.create(options);
}
