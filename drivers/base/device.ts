import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { KernelError } from "../../lib/errno.js";
import type { Capability } from "../../security/index.js";

export type DeviceState = "created" | "open" | "revoking" | "closed";

export type KernelToolDefinition = ToolDefinition & {
  readonly requiredCapabilities?: readonly Capability[];
};

export function attachToolCapabilities<T extends ToolDefinition>(
  tool: T,
  requiredCapabilities: readonly Capability[]
): T & { readonly requiredCapabilities: readonly Capability[] } {
  return Object.assign(tool, { requiredCapabilities });
}

/**
 * Managed external device with dual-phase active-operation revocation
 * (inspired by Linux sysfs_dirent s_active):
 * - close() immediately marks state="revoking" so new operations fail with -ENODEV.
 * - waits for in-flight operations to drain before invoking onClose().
 * - close() is idempotent and safe under concurrent calls.
 */
export abstract class ManagedDevice {
  readonly name: string;
  readonly kind: string;

  private _state: DeviceState = "created";
  private _activeOps = 0;
  private drainResolvers: Array<() => void> = [];
  private closingPromise: Promise<void> | null = null;

  constructor(name: string, kind: string) {
    this.name = name;
    this.kind = kind;
  }

  get state(): DeviceState {
    return this._state;
  }

  get activeOps(): number {
    return this._activeOps;
  }

  get isOpen(): boolean {
    return this._state === "open";
  }

  async open(): Promise<void> {
    if (this._state === "open") {
      return;
    }
    if (this._state === "revoking" || this._state === "closed") {
      throw new KernelError(
        "ENODEV",
        `Device "${this.name}" (${this.kind}) is already closed and cannot be reopened.`
      );
    }
    await this.onOpen();
    this._state = "open";
  }

  protected async withActive<T>(fn: () => Promise<T> | T): Promise<T> {
    if (this._state !== "open") {
      throw new KernelError(
        "ENODEV",
        `Device "${this.name}" (${this.kind}) is not open (state=${this._state}).`
      );
    }
    this._activeOps += 1;
    try {
      return await fn();
    } finally {
      this._activeOps -= 1;
      if (this._activeOps === 0 && this.drainResolvers.length > 0) {
        const waiters = this.drainResolvers.splice(0, this.drainResolvers.length);
        for (const resolve of waiters) {
          resolve();
        }
      }
    }
  }

  async close(drainTimeoutMs: number = 5_000): Promise<void> {
    if (this._state === "closed") {
      return;
    }
    if (this.closingPromise) {
      return this.closingPromise;
    }

    const wasCreatedOnly = this._state === "created";
    this._state = "revoking";

    this.closingPromise = (async () => {
      try {
        if (this._activeOps > 0) {
          await this.waitForDrain(drainTimeoutMs);
        }
        if (!wasCreatedOnly) {
          await this.onClose();
        }
      } finally {
        this._state = "closed";
      }
    })();

    return this.closingPromise;
  }

  private waitForDrain(timeoutMs: number): Promise<void> {
    if (this._activeOps === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.drainResolvers.push(done);
    });
  }

  protected abstract onOpen(): Promise<void> | void;
  protected abstract onClose(): Promise<void> | void;
}
