import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AuditContext } from "../../audit/index.js";
import type { ResourceTable } from "../../drivers/index.js";
import type { HookChain } from "../../lib/index.js";
import type { ContextAddressSpace, ReclaimEngine } from "../../mm/index.js";
import type {
  Capability,
  CapabilityMask,
  SecurityGate,
  SyscallContentBlock,
} from "../../security/index.js";
import type { StopControl } from "../signal.js";
import type { LimitRuleFn, ResourceLimits } from "./rlimit.js";

export type TaskState =
  | "created"
  | "running"
  | "waiting_tool"
  | "completed"
  | "aborted"
  | "failed";

export interface KernelHookPayloads {
  [key: string]: unknown;
  context: {
    messages: AgentMessage[];
  };
  syscall_entry: {
    toolCallId: string;
    toolName: string;
    input: unknown;
    requiredCapabilities?: readonly Capability[];
  };
  syscall_exit: {
    toolCallId: string;
    toolName: string;
    content: readonly SyscallContentBlock[];
    isError: boolean;
  };
  turn_end: {
    messages: AgentMessage[];
    toolResultCount: number;
  };
}

export interface KernelHookContexts {
  [key: string]: unknown;
  context: { task: AgentTask };
  syscall_entry: { task: AgentTask };
  syscall_exit: { task: AgentTask };
  turn_end: { task: AgentTask };
}

export type KernelHookChain = HookChain<KernelHookPayloads, KernelHookContexts>;

/**
 * Lean, idiomatic TypeScript AgentTask (distilled from Linux task_struct):
 * orthogonal composition of limits, capabilities/security, context mm,
 * managed resources, boundary stop signal, hooks, and audit context.
 */
export interface AgentTask {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
  readonly children: AgentTask[];

  state: TaskState;

  readonly limits: ResourceLimits;
  readonly extraLimitRules: readonly LimitRuleFn[];
  readonly capabilities: CapabilityMask;
  readonly security: SecurityGate;
  readonly mm: ContextAddressSpace;
  readonly reclaim: ReclaimEngine;
  readonly resources: ResourceTable;
  readonly stop: StopControl;
  readonly audit: AuditContext;
  readonly hooks: KernelHookChain;
}
