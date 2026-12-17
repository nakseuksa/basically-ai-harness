import crypto from "node:crypto";
import { AuditContext, type AuditRule } from "../../audit/index.js";
import { ResourceTable } from "../../drivers/index.js";
import { HookChain, KernelError } from "../../lib/index.js";
import {
  ContextAddressSpace,
  ReclaimEngine,
  type ContextAddressSpaceOptions,
  type ContextShrinker,
  type SummarizerFn,
} from "../../mm/index.js";
import {
  ALL_CAPABILITIES,
  SecurityGate,
  type CapabilityMask,
  type SecurityPolicy,
} from "../../security/index.js";
import { StopControl } from "../signal.js";
import {
  createResourceLimits,
  inheritLimits,
  type LimitRuleFn,
  type ResourceLimits,
} from "./rlimit.js";
import type {
  AgentTask,
  KernelHookContexts,
  KernelHookPayloads,
  TaskState,
} from "./task.js";

export interface CreateTaskOptions {
  readonly id?: string;
  readonly traceId?: string;
  readonly limits?: Partial<ResourceLimits>;
  readonly extraLimitRules?: readonly LimitRuleFn[];
  readonly capabilities?: CapabilityMask;
  readonly securityPolicies?: readonly SecurityPolicy[];
  readonly mm?: ContextAddressSpaceOptions;
  readonly shrinkers?: readonly ContextShrinker[];
  readonly summarizer?: SummarizerFn;
  readonly onCompact?: () => void;
  readonly onTrim?: () => void;
  readonly auditEnabled?: boolean;
  readonly auditRules?: readonly AuditRule[];
  readonly resources?: ResourceTable;
}

export interface CloneTaskOptions {
  readonly id?: string;
  readonly limits?: Partial<ResourceLimits>;
  readonly extraLimitRules?: readonly LimitRuleFn[];
  readonly capabilityMask?: CapabilityMask;
  readonly extraSecurityPolicies?: readonly SecurityPolicy[];
  readonly mm?: ContextAddressSpaceOptions;
  readonly shrinkers?: readonly ContextShrinker[];
  readonly summarizer?: SummarizerFn;
  readonly borrowResources?: readonly string[];
}

export function createRootTask(options: CreateTaskOptions = {}): AgentTask {
  const id = options.id ?? `task-${crypto.randomUUID().slice(0, 8)}`;
  const audit = new AuditContext({
    taskId: id,
    traceId: options.traceId,
    enabled: options.auditEnabled ?? true,
    rules: options.auditRules,
  });

  const capabilities = options.capabilities ?? ALL_CAPABILITIES;
  const security = new SecurityGate({
    capabilities,
    policies: options.securityPolicies,
    audit,
  });

  const mm = new ContextAddressSpace(options.mm);
  const reclaim = new ReclaimEngine({
    addressSpace: mm,
    shrinkers: options.shrinkers,
    summarizer: options.summarizer,
    onCompact: options.onCompact,
    onTrim: options.onTrim,
  });

  return {
    id,
    parentId: null,
    depth: 0,
    children: [],
    state: "created",
    limits: createResourceLimits(options.limits),
    extraLimitRules: [...(options.extraLimitRules ?? [])],
    capabilities: security.capabilities,
    security,
    mm,
    reclaim,
    resources: options.resources ?? new ResourceTable(),
    stop: new StopControl(),
    audit,
    hooks: new HookChain<KernelHookPayloads, KernelHookContexts>(),
  };
}

/**
 * Spawn an isolated child AgentTask (distilled from Linux copy_process):
 * - Enforces structural subagent recursion depth limit (AUD-022).
 * - Monotonically tightens ResourceLimits and CapabilityMask.
 * - Inherits parent SecurityGate policies and inheritable hooks.
 * - Allocates an isolated ContextAddressSpace (mm).
 * - Borrows requested parent device handles without transferring close ownership.
 * - Links StopControl for cascade cancellation and AuditContext for traceId inheritance.
 */
export function cloneTask(
  parent: AgentTask,
  options: CloneTaskOptions = {}
): AgentTask {
  if (parent.limits.maxSubagentDepth <= 0) {
    throw new KernelError(
      "EPERM",
      `Security violation: sub-agent delegation depth limit exceeded (parent=${parent.id}, depth=${parent.depth}).`
    );
  }

  const id = options.id ?? `task-${crypto.randomUUID().slice(0, 8)}`;
  const childAudit = parent.audit.forkChild(id);
  const childSecurity = parent.security.fork({
    capabilityMask: options.capabilityMask,
    extraPolicies: options.extraSecurityPolicies,
    audit: childAudit,
  });

  const childMm = parent.mm.cloneIsolated(options.mm);
  const childReclaim = new ReclaimEngine({
    addressSpace: childMm,
    shrinkers: options.shrinkers,
    summarizer: options.summarizer,
  });

  const childResources = new ResourceTable();
  if (options.borrowResources && options.borrowResources.length > 0) {
    childResources.borrowFrom(parent.resources, options.borrowResources);
  }

  const childStop = new StopControl();
  parent.stop.attachChild(childStop);

  const childHooks = parent.hooks.clone((h) => h.inheritable === true);

  const child: AgentTask = {
    id,
    parentId: parent.id,
    depth: parent.depth + 1,
    children: [],
    state: "created",
    limits: inheritLimits(parent.limits, options.limits),
    extraLimitRules: [...(options.extraLimitRules ?? [])],
    capabilities: childSecurity.capabilities,
    security: childSecurity,
    mm: childMm,
    reclaim: childReclaim,
    resources: childResources,
    stop: childStop,
    audit: childAudit,
    hooks: childHooks,
  };

  parent.children.push(child);
  return child;
}

/**
 * Cleanly exit a task, releasing all owned devices in LIFO order while preserving
 * borrowed parent handles.
 */
export async function exitTask(
  task: AgentTask,
  finalState: Extract<TaskState, "completed" | "aborted" | "failed">,
  parent?: AgentTask
): Promise<void> {
  task.state = finalState;
  if (parent) {
    parent.stop.detachChild(task.stop);
  }
  await task.resources.releaseAll();
}
