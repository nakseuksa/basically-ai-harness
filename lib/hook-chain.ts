import { KernelError } from "./errno.js";

/**
 * Netfilter-inspired numeric priority ladder.
 * Lower numbers execute earlier; equal priorities preserve registration order.
 */
export const HOOK_PRIORITY = {
  FIRST: -1000,
  SECURITY: -200,
  MM_COMPACT: -150,
  RLIMIT: -100,
  MM_TRUNCATE: 0,
  MM_TRIM: 100,
  USER: 150,
  AUDIT: 200,
  LAST: 1000,
} as const;

export type HookVerdict<TPayload, TResult = unknown> =
  | { verdict: "accept" }
  | { verdict: "modify"; payload: TPayload }
  | { verdict: "drop"; reason: string }
  | { verdict: "stolen"; result?: TResult };

export type HookHandler<TPayload, TContext, TResult = unknown> = (
  payload: TPayload,
  ctx: TContext
) =>
  | Promise<HookVerdict<TPayload, TResult> | void | undefined>
  | HookVerdict<TPayload, TResult>
  | void
  | undefined;

export interface HookRegistration<
  TPoint extends string,
  TPayload,
  TContext,
  TResult = unknown,
> {
  point: TPoint;
  priority: number;
  name?: string;
  owner?: string;
  inheritable?: boolean;
  handler: HookHandler<TPayload, TContext, TResult>;
}

export interface RegisteredHook<
  TPoint extends string,
  TPayload,
  TContext,
  TResult = unknown,
> extends HookRegistration<TPoint, TPayload, TContext, TResult> {
  readonly id: number;
  readonly seq: number;
}

export type HookRunOutcome<TPayload, TResult = unknown> =
  | {
      verdict: "accept";
      payload: TPayload;
      modified: boolean;
    }
  | {
      verdict: "drop";
      reason: string;
      payload: TPayload;
      modified: boolean;
      droppedBy?: string;
    }
  | {
      verdict: "stolen";
      result?: TResult;
      payload: TPayload;
      modified: boolean;
      stolenBy?: string;
    };

/**
 * Generic priority-ordered hook pipeline (inspired by Linux netfilter nf_hook_ops).
 * Decouples subsystem execution order from registration order.
 */
export class HookChain<
  TPayloadMap extends Record<string, unknown>,
  TContextMap extends Record<keyof TPayloadMap, unknown> = {
    [K in keyof TPayloadMap]: void;
  },
> {
  private nextId = 1;
  private nextSeq = 1;
  private readonly buckets = new Map<
    string,
    RegisteredHook<string, unknown, unknown, unknown>[]
  >();

  register<TPoint extends Extract<keyof TPayloadMap, string>, TResult = unknown>(
    entry: HookRegistration<TPoint, TPayloadMap[TPoint], TContextMap[TPoint], TResult>
  ): () => void {
    if (typeof entry.priority !== "number" || !Number.isFinite(entry.priority)) {
      throw new KernelError(
        "EINVAL",
        `Hook priority must be a finite number (got ${String(entry.priority)} for "${entry.name ?? entry.point}").`
      );
    }
    const id = this.nextId++;
    const seq = this.nextSeq++;
    const record: RegisteredHook<string, unknown, unknown, unknown> = {
      ...entry,
      id,
      seq,
      handler: entry.handler as HookHandler<unknown, unknown, unknown>,
    };

    const list = this.buckets.get(entry.point) ?? [];
    list.push(record);
    list.sort((a, b) => a.priority - b.priority || a.seq - b.seq);
    this.buckets.set(entry.point, list);

    return () => {
      this.unregisterById(entry.point, id);
    };
  }

  unregisterById(point: Extract<keyof TPayloadMap, string>, id: number): boolean {
    const list = this.buckets.get(point);
    if (!list) return false;
    const idx = list.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    return true;
  }

  unregisterByOwner(owner: string): number {
    let removed = 0;
    for (const [point, list] of this.buckets.entries()) {
      const remaining = list.filter((item) => item.owner !== owner);
      removed += list.length - remaining.length;
      this.buckets.set(point, remaining);
    }
    return removed;
  }

  list<TPoint extends Extract<keyof TPayloadMap, string>>(
    point?: TPoint
  ): readonly RegisteredHook<string, unknown, unknown, unknown>[] {
    if (point !== undefined) {
      return [...(this.buckets.get(point) ?? [])];
    }
    const all: RegisteredHook<string, unknown, unknown, unknown>[] = [];
    for (const list of this.buckets.values()) {
      all.push(...list);
    }
    return all;
  }

  clone(
    predicate?: (hook: RegisteredHook<string, unknown, unknown, unknown>) => boolean
  ): HookChain<TPayloadMap, TContextMap> {
    const copy = new HookChain<TPayloadMap, TContextMap>();
    for (const [point, list] of this.buckets.entries()) {
      for (const item of list) {
        if (!predicate || predicate(item)) {
          copy.register({
            point: point as Extract<keyof TPayloadMap, string>,
            priority: item.priority,
            name: item.name,
            owner: item.owner,
            inheritable: item.inheritable,
            handler: item.handler as HookHandler<
              TPayloadMap[Extract<keyof TPayloadMap, string>],
              TContextMap[Extract<keyof TPayloadMap, string>],
              unknown
            >,
          });
        }
      }
    }
    return copy;
  }

  async run<TPoint extends Extract<keyof TPayloadMap, string>, TResult = unknown>(
    point: TPoint,
    initialPayload: TPayloadMap[TPoint],
    ctx: TContextMap[TPoint]
  ): Promise<HookRunOutcome<TPayloadMap[TPoint], TResult>> {
    const list = this.buckets.get(point);
    if (!list || list.length === 0) {
      return { verdict: "accept", payload: initialPayload, modified: false };
    }

    let current = initialPayload;
    let modified = false;
    // Snapshot so handlers registering/unregistering hooks mid-run don't corrupt iteration
    const snapshot = [...list];

    for (const entry of snapshot) {
      const outcome = await entry.handler(current, ctx);
      if (outcome === undefined || outcome === null) {
        continue;
      }
      if (typeof outcome !== "object" || !("verdict" in outcome)) {
        throw new KernelError(
          "EINVAL",
          `Invalid hook return value from "${entry.name ?? entry.owner ?? entry.point}": expected HookVerdict or void.`
        );
      }
      if (outcome.verdict === "accept") {
        continue;
      }
      if (outcome.verdict === "modify") {
        if (!("payload" in outcome)) {
          throw new KernelError(
            "EINVAL",
            `Invalid "modify" verdict from "${entry.name ?? entry.owner ?? entry.point}": missing payload.`
          );
        }
        current = outcome.payload as TPayloadMap[TPoint];
        modified = true;
        continue;
      }
      if (outcome.verdict === "drop") {
        if (typeof outcome.reason !== "string") {
          throw new KernelError(
            "EINVAL",
            `Invalid "drop" verdict from "${entry.name ?? entry.owner ?? entry.point}": reason must be a string.`
          );
        }
        return {
          verdict: "drop",
          reason: outcome.reason,
          payload: current,
          modified,
          droppedBy: entry.name ?? entry.owner,
        };
      }
      if (outcome.verdict === "stolen") {
        return {
          verdict: "stolen",
          result: outcome.result as TResult | undefined,
          payload: current,
          modified,
          stolenBy: entry.name ?? entry.owner,
        };
      }
      throw new KernelError(
        "EINVAL",
        `Unknown hook verdict "${String((outcome as { verdict?: unknown }).verdict)}" from "${entry.name ?? entry.owner ?? entry.point}".`
      );
    }

    return { verdict: "accept", payload: current, modified };
  }
}
