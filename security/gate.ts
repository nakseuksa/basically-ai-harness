import type { AuditContext } from "../audit/index.js";
import {
  ALL_CAPABILITIES,
  attenuateCapabilities,
  hasCapabilities,
  type Capability,
  type CapabilityMask,
} from "./acl.js";

export interface SyscallEntryInput {
  readonly toolName: string;
  readonly input: unknown;
  readonly requiredCapabilities?: readonly Capability[];
}

export interface SyscallContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly [key: string]: unknown;
}

export interface SyscallExitInput {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly content: readonly SyscallContentBlock[];
  readonly isError?: boolean;
}

export type SecurityDecision =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string; readonly capability?: Capability };

export interface SecurityPolicy {
  readonly name: string;
  onEntry?(entry: SyscallEntryInput): SecurityDecision | void;
  onExit?(exit: SyscallExitInput): readonly SyscallContentBlock[] | void;
}

export interface SecurityGateOptions {
  capabilities?: CapabilityMask;
  policies?: readonly SecurityPolicy[];
  audit?: AuditContext;
}

/**
 * LSM-inspired security gate operating at syscall entry and exit boundaries.
 * Enforces capability ceilings (ACL_MASK) and pluggable security policies,
 * recording AVC-style audit entries on denial/redaction.
 */
export class SecurityGate {
  readonly capabilities: CapabilityMask;
  readonly policies: readonly SecurityPolicy[];
  private readonly audit?: AuditContext;

  constructor(options: SecurityGateOptions = {}) {
    this.capabilities = options.capabilities ?? ALL_CAPABILITIES;
    this.policies = [...(options.policies ?? [])];
    this.audit = options.audit;
  }

  checkEntry(entry: SyscallEntryInput): SecurityDecision {
    const capCheck = hasCapabilities(this.capabilities, entry.requiredCapabilities);
    if (!capCheck.ok) {
      const missing = capCheck.missing[0]!;
      const reason = `策略拒绝：任务缺少所需权限 [${capCheck.missing.join(", ")}] 无法调用工具 "${entry.toolName}"`;
      this.audit?.recordSecurity({
        decision: "deny",
        toolName: entry.toolName,
        reason,
        capability: missing,
      });
      return { allow: false, reason, capability: missing };
    }

    for (const policy of this.policies) {
      const decision = policy.onEntry?.(entry);
      if (decision && !decision.allow) {
        this.audit?.recordSecurity({
          decision: "deny",
          toolName: entry.toolName,
          reason: decision.reason,
          capability: decision.capability,
        });
        return decision;
      }
    }

    return { allow: true };
  }

  filterExit(exit: SyscallExitInput): {
    content: readonly SyscallContentBlock[];
    modified: boolean;
  } {
    let current = exit.content;
    let modified = false;

    for (const policy of this.policies) {
      const next = policy.onExit?.({ ...exit, content: current });
      if (next && next !== current) {
        current = next;
        modified = true;
        this.audit?.recordSecurity({
          decision: "redact",
          toolName: exit.toolName,
          reason: `Output transformed by security policy "${policy.name}"`,
        });
      }
    }

    return { content: current, modified };
  }

  /**
   * Fork a child SecurityGate: monotonically attenuates capabilities and
   * automatically inherits all parent policies (AUD-022).
   */
  fork(options?: {
    capabilityMask?: CapabilityMask;
    extraPolicies?: readonly SecurityPolicy[];
    audit?: AuditContext;
  }): SecurityGate {
    const childCaps = options?.capabilityMask
      ? attenuateCapabilities(this.capabilities, options.capabilityMask)
      : this.capabilities;
    return new SecurityGate({
      capabilities: childCaps,
      policies: [...this.policies, ...(options?.extraPolicies ?? [])],
      audit: options?.audit,
    });
  }
}
