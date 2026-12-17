import { KernelError } from "../lib/errno.js";
import type { SecurityPolicy } from "../security/index.js";
import type {
  KernelHookContexts,
  KernelHookPayloads,
} from "../kernel/index.js";
import type { HookRegistration } from "../lib/index.js";
import type { ComputeRuntime } from "../topology/index.js";

export interface KernelModuleContext {
  readonly topology: ComputeRuntime;
  addSecurityPolicy(policy: SecurityPolicy): void;
  registerHook<TPoint extends Extract<keyof KernelHookPayloads, string>>(
    entry: Omit<
      HookRegistration<
        TPoint,
        KernelHookPayloads[TPoint],
        KernelHookContexts[TPoint]
      >,
      "owner"
    >
  ): void;
}

export interface KernelModule {
  readonly name: string;
  readonly depends?: readonly string[];
  init(ctx: KernelModuleContext): Promise<void> | void;
  exit?(ctx: KernelModuleContext): Promise<void> | void;
}

interface LoadedModuleRecord {
  readonly module: KernelModule;
  readonly policyNames: string[];
}

/**
 * Loadable KernelModule registry (inspired by Linux kernel/module.c):
 * - Validates prerequisite dependencies on load.
 * - Blocks unloading while dependent modules remain loaded (reverse-use check).
 * - Automatically strips hooks and security policies owned by an unloaded module.
 */
export class ModuleManager {
  private readonly loaded = new Map<string, LoadedModuleRecord>();
  private readonly loadOrder: string[] = [];

  list(): readonly string[] {
    return [...this.loadOrder];
  }

  has(name: string): boolean {
    return this.loaded.has(name);
  }

  async load(
    mod: KernelModule,
    createCtx: (owner: string, record: LoadedModuleRecord) => KernelModuleContext
  ): Promise<void> {
    if (this.loaded.has(mod.name)) {
      throw new KernelError(
        "EBUSY",
        `Kernel module "${mod.name}" is already loaded.`
      );
    }

    for (const dep of mod.depends ?? []) {
      if (!this.loaded.has(dep)) {
        throw new KernelError(
          "ENOENT",
          `Cannot load module "${mod.name}": missing dependency "${dep}".`
        );
      }
    }

    const record: LoadedModuleRecord = { module: mod, policyNames: [] };
    const ctx = createCtx(mod.name, record);
    await mod.init(ctx);
    this.loaded.set(mod.name, record);
    this.loadOrder.push(mod.name);
  }

  async unload(
    name: string,
    createCtx: (owner: string, record: LoadedModuleRecord) => KernelModuleContext,
    onCleanupOwner: (owner: string, policyNames: readonly string[]) => void
  ): Promise<void> {
    const record = this.loaded.get(name);
    if (!record) {
      throw new KernelError("ENOENT", `Kernel module "${name}" is not loaded.`);
    }

    const dependents: string[] = [];
    for (const [otherName, otherRec] of this.loaded.entries()) {
      if (otherName !== name && otherRec.module.depends?.includes(name)) {
        dependents.push(otherName);
      }
    }
    if (dependents.length > 0) {
      throw new KernelError(
        "EBUSY",
        `Cannot unload module "${name}": still required by [${dependents.join(", ")}].`
      );
    }

    const ctx = createCtx(name, record);
    try {
      await record.module.exit?.(ctx);
    } finally {
      onCleanupOwner(name, record.policyNames);
      this.loaded.delete(name);
      const idx = this.loadOrder.indexOf(name);
      if (idx >= 0) this.loadOrder.splice(idx, 1);
    }
  }

  async unloadAll(
    createCtx: (owner: string, record: LoadedModuleRecord) => KernelModuleContext,
    onCleanupOwner: (owner: string, policyNames: readonly string[]) => void
  ): Promise<void> {
    const reversed = [...this.loadOrder].reverse();
    for (const name of reversed) {
      if (this.loaded.has(name)) {
        await this.unload(name, createCtx, onCleanupOwner);
      }
    }
  }
}
