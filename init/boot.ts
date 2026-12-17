import {
  createRootTask,
  executeTask,
  type CreateTaskOptions,
  type ExecuteTaskOptions,
  type KernelHookChain,
  type KernelHookContexts,
  type KernelHookPayloads,
  type TaskExecutionResult,
} from "../kernel/index.js";
import { HookChain } from "../lib/index.js";
import type { SecurityPolicy } from "../security/index.js";
import {
  setupTopology,
  type ComputeRuntime,
  type ComputeRuntimeOptions,
} from "../topology/index.js";
import {
  ModuleManager,
  type KernelModule,
  type KernelModuleContext,
} from "./module.js";
import {
  runSupervised,
  type SupervisedOptions,
  type SupervisedResult,
} from "./supervisor.js";

export interface BootKernelOptions {
  readonly topology?: ComputeRuntimeOptions;
  readonly runtime?: ComputeRuntime;
  readonly defaultSecurityPolicies?: readonly SecurityPolicy[];
  readonly modules?: readonly KernelModule[];
}

/**
 * Booted kernel facade (analogous to Linux start_kernel() runtime state).
 * Coordinates topology, loadable modules, default security policies/hooks,
 * single-task execution, and supervised verify-retry runs.
 */
export class HarnessKernel {
  readonly topology: ComputeRuntime;
  readonly modules = new ModuleManager();
  private readonly securityPolicies: SecurityPolicy[] = [];
  private readonly globalHooks: KernelHookChain = new HookChain<
    KernelHookPayloads,
    KernelHookContexts
  >();

  constructor(
    topology: ComputeRuntime,
    defaultSecurityPolicies: readonly SecurityPolicy[] = []
  ) {
    this.topology = topology;
    this.securityPolicies.push(...defaultSecurityPolicies);
  }

  private createModuleContext(
    owner: string,
    record: { policyNames: string[] }
  ): KernelModuleContext {
    return {
      topology: this.topology,
      addSecurityPolicy: (policy) => {
        this.securityPolicies.push(policy);
        record.policyNames.push(policy.name);
      },
      registerHook: (entry) => {
        this.globalHooks.register({
          ...entry,
          owner,
        });
      },
    };
  }

  private cleanupOwner(owner: string, policyNames: readonly string[]): void {
    this.globalHooks.unregisterByOwner(owner);
    if (policyNames.length > 0) {
      const toRemove = new Set(policyNames);
      for (let i = this.securityPolicies.length - 1; i >= 0; i--) {
        if (toRemove.has(this.securityPolicies[i]!.name)) {
          this.securityPolicies.splice(i, 1);
        }
      }
    }
  }

  async loadModule(mod: KernelModule): Promise<void> {
    await this.modules.load(mod, (owner, rec) =>
      this.createModuleContext(owner, rec)
    );
  }

  async unloadModule(name: string): Promise<void> {
    await this.modules.unload(
      name,
      (owner, rec) => this.createModuleContext(owner, rec),
      (owner, policyNames) => this.cleanupOwner(owner, policyNames)
    );
  }

  getSecurityPolicies(): readonly SecurityPolicy[] {
    return [...this.securityPolicies];
  }

  createTask(options: CreateTaskOptions = {}) {
    const task = createRootTask({
      ...options,
      securityPolicies: [
        ...this.securityPolicies,
        ...(options.securityPolicies ?? []),
      ],
    });
    for (const hook of this.globalHooks.list()) {
      task.hooks.register({
        point: hook.point as Extract<keyof KernelHookPayloads, string>,
        priority: hook.priority,
        name: hook.name,
        owner: hook.owner,
        inheritable: hook.inheritable,
        handler: hook.handler as never,
      });
    }
    return task;
  }

  async runTask(
    options: Omit<ExecuteTaskOptions, "runtime">
  ): Promise<TaskExecutionResult> {
    const task = options.task ?? this.createTask(options.taskOptions);
    return executeTask({
      ...options,
      runtime: this.topology,
      task,
    });
  }

  async runSupervised<TState = unknown>(
    options: Omit<SupervisedOptions<TState>, "runtime">
  ): Promise<SupervisedResult> {
    return runSupervised({
      ...options,
      runtime: this.topology,
      taskOptions: {
        ...options.taskOptions,
        securityPolicies: [
          ...this.securityPolicies,
          ...(options.taskOptions?.securityPolicies ?? []),
        ],
      },
      setupAttempt: async (ctx) => {
        for (const hook of this.globalHooks.list()) {
          ctx.task.hooks.register({
            point: hook.point as Extract<keyof KernelHookPayloads, string>,
            priority: hook.priority,
            name: hook.name,
            owner: hook.owner,
            inheritable: hook.inheritable,
            handler: hook.handler as never,
          });
        }
        return options.setupAttempt(ctx);
      },
    });
  }

  async shutdown(): Promise<void> {
    await this.modules.unloadAll(
      (owner, rec) => this.createModuleContext(owner, rec),
      (owner, policyNames) => this.cleanupOwner(owner, policyNames)
    );
  }
}

/**
 * Staged kernel bootstrap (analogous to Linux start_kernel()):
 * 1. arch + topology
 * 2. default security & core subsystems
 * 3. declared KernelModules in order
 */
export async function bootKernel(
  options: BootKernelOptions = {}
): Promise<HarnessKernel> {
  const topology =
    options.runtime ?? (await setupTopology(options.topology));
  const kernel = new HarnessKernel(
    topology,
    options.defaultSecurityPolicies ?? []
  );

  for (const mod of options.modules ?? []) {
    await kernel.loadModule(mod);
  }

  return kernel;
}
