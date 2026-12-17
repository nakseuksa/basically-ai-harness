export type StopKind = "success" | "cancelled" | "timeout" | "guardrail";

export type StopCheckpoint = "before_llm" | "after_tools" | "turn_end";

export interface StopSignal {
  readonly kind: StopKind;
  readonly reason: string;
  readonly source?: string;
  readonly timestamp: number;
}

export interface RaiseStopInput {
  readonly kind: StopKind;
  readonly reason: string;
  readonly source?: string;
  readonly immediateAbort?: boolean;
}

export interface DeliverStopContext {
  readonly hasToolCalls?: boolean;
}

/**
 * Deterministic arbitration priority when multiple stop signals occur in the same turn.
 * Early success beats resource limits so a successful final tool call is never masked by maxIterations.
 */
const STOP_KIND_PRIORITY: Record<StopKind, number> = {
  success: 100,
  cancelled: 80,
  timeout: 80,
  guardrail: 50,
};

/**
 * Lightweight control-plane stop mechanism (distilled from Linux signal delivery):
 * - Decouples async signal raising (hooks, limits, timeouts, parent cancel) from
 *   deterministic delivery at safe turn/syscall checkpoints.
 * - Bridges hard stops to AbortSignal and cascades cancellation to child tasks.
 * - Respects AUD-006: budget guardrails never swallow a natural final-answer turn.
 */
export class StopControl {
  private readonly controller = new AbortController();
  private readonly children = new Set<StopControl>();
  private winningSignal: StopSignal | null = null;
  private deliveredSignal: StopSignal | null = null;

  get abortSignal(): AbortSignal {
    return this.controller.signal;
  }

  get isPending(): boolean {
    return this.winningSignal !== null;
  }

  get delivered(): StopSignal | null {
    return this.deliveredSignal;
  }

  getWinningSignal(): StopSignal | null {
    return this.winningSignal;
  }

  attachChild(child: StopControl): void {
    this.children.add(child);
    if (this.deliveredSignal && this.deliveredSignal.kind !== "success") {
      child.raise({
        kind: "cancelled",
        reason: `Parent task stopped (${this.deliveredSignal.kind}): ${this.deliveredSignal.reason}`,
        source: "parent-cascade",
        immediateAbort: true,
      });
      return;
    }
    if (
      this.winningSignal &&
      (this.winningSignal.kind === "cancelled" ||
        this.winningSignal.kind === "timeout")
    ) {
      child.raise({
        kind: "cancelled",
        reason: `Parent task stopped: ${this.winningSignal.reason}`,
        source: "parent-cascade",
        immediateAbort: true,
      });
    }
  }

  detachChild(child: StopControl): void {
    this.children.delete(child);
  }

  private cascadeCancelToChildren(kind: StopKind, reason: string): void {
    for (const child of this.children) {
      child.raise({
        kind: "cancelled",
        reason: `Parent task stopped (${kind}): ${reason}`,
        source: "parent-cascade",
        immediateAbort: true,
      });
    }
  }

  raise(input: RaiseStopInput): StopSignal {
    const candidate: StopSignal = {
      kind: input.kind,
      reason: input.reason,
      source: input.source,
      timestamp: Date.now(),
    };

    if (
      !this.winningSignal ||
      STOP_KIND_PRIORITY[candidate.kind] >
        STOP_KIND_PRIORITY[this.winningSignal.kind]
    ) {
      this.winningSignal = candidate;
    }

    const hardStop =
      input.immediateAbort === true ||
      input.kind === "cancelled" ||
      input.kind === "timeout";

    if (hardStop && !this.controller.signal.aborted) {
      this.controller.abort(candidate.reason);
    }

    // Only cascade immediately on hard stops; soft guardrails cascade on delivery
    // so AUD-006 suppressed budget signals never prematurely abort child tasks.
    if (hardStop && input.kind !== "success") {
      this.cascadeCancelToChildren(input.kind, input.reason);
    }

    return this.winningSignal;
  }

  /**
   * Deliver pending stop signal at a safe boundary checkpoint.
   * AUD-006: at turn_end when the model emitted a direct final text answer (no tool calls),
   * budget guardrail limits are suppressed so valid answers are never discarded.
   */
  deliver(
    checkpoint: StopCheckpoint,
    ctx?: DeliverStopContext
  ): StopSignal | null {
    if (this.deliveredSignal) {
      return this.deliveredSignal;
    }
    const pending = this.winningSignal;
    if (!pending) {
      return null;
    }

    if (
      checkpoint === "turn_end" &&
      ctx?.hasToolCalls === false &&
      pending.kind === "guardrail"
    ) {
      // Clear suppressed budget signal so it doesn't leak after natural exit
      this.winningSignal = null;
      return null;
    }

    this.deliveredSignal = pending;
    if (!this.controller.signal.aborted) {
      this.controller.abort(pending.reason);
    }
    if (pending.kind !== "success") {
      this.cascadeCancelToChildren(pending.kind, pending.reason);
    }
    return pending;
  }
}
