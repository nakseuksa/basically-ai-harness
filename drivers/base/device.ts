import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { KernelError } from "../../lib/errno.js";
import type { Capability } from "../../security/index.js";

export type DeviceState = "created" | "opening" | "open" | "revoking" | "closed";

export type KernelToolDefinition = ToolDefinition & {
  readonly requiredCapabilities?: readonly Capability[];
};

export function attachToolCapabilities<T extends ToolDefinition>(
  tool: T,
  requiredCapabilities: readonly Capability[]
): T & { readonly requiredCapabilities: readonly Capability[] } {
  return {
    ...tool,
    requiredCapabilities: [...requiredCapabilities],
  };
}

/**
 * Abstract managed device driver with active-operation revocation
 * (inspired by Linux sysfs_dirent.s_active):
 * - Deduplicates concurrent open() calls via opening state & shared promise.
 * - Prevents resurrection if close() is invoked while open() is in flight.
 * - close() transitions immediately to "revoking", rejects new ops with -ENODEV,
 *   waits for in-flight ops to drain, revokes dependent views, then runs onClose() once.
 */
export abstract class ManagedDevice {
  readonly name: string;
  readonly kind: string;

  private _state: DeviceState = "created";
  private _activeOps = 0;
  private rawOpenPromise: Promise<void> | null = null;
  private openingPromise: Promise<void> | null = null;
  private closingPromise: Promise<void> | null = null;
  private closeRequested = false;
  private backendOpened = false;
  private readonly drainResolvers: Array<() => void> = [];
  private readonly dependents = new Set<ManagedDevice>();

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

  protected registerDependent(child: ManagedDevice): void {
    this.dependents.add(child);
  }

  async open(): Promise<void> {
    if (this._state === "open") {
      return;
    }
    if (this._state === "opening" && this.openingPromise) {
      return this.openingPromise;
    }
    if (
      this._state === "revoking" ||
      this._state === "closed" ||
      this.closeRequested
    ) {
      throw new KernelError(
        "ENODEV",
        `Device "${this.name}" (${this.kind}) is already closed and cannot be reopened.`
      );
    }

    this._state = "opening";
    const rawOpen = (async () => {
      try {
        await this.onOpen();
        this.backendOpened = true;
      } catch (err) {
        if (!this.closeRequested && this._state === "opening") {
          this._state = "created";
        }
        throw err;
      }
    })();
    this.rawOpenPromise = rawOpen;

    let fullOpen!: Promise<void>;
    fullOpen = (async () => {
      try {
        await rawOpen;
      } finally {
        if (this.rawOpenPromise === rawOpen) {
          this.rawOpenPromise = null;
        }
        if (this.openingPromise === fullOpen) {
          this.openingPromise = null;
        }
      }

      if (this.closeRequested || this._state !== "opening") {
        if (this.closingPromise) {
          await this.closingPromise;
        }
        throw new KernelError(
          "ENODEV",
          `Device "${this.name}" (${this.kind}) was closed while opening.`
        );
      }

      this._state = "open";
    })();

    this.openingPromise = fullOpen;
    return fullOpen;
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

    this.closeRequested = true;
    const pendingRawOpen = this.rawOpenPromise;
    this._state = "revoking";

    this.closingPromise = (async () => {
      const errors: unknown[] = [];
      try {
        for (const dep of [...this.dependents]) {
          this.dependents.delete(dep);
          try {
            await dep.close(drainTimeoutMs);
          } catch (err) {
            errors.push(err);
          }
        }

        if (pendingRawOpen) {
          await pendingRawOpen.catch(() => {});
        }

        if (this._activeOps > 0) {
          await this.waitForDrain(drainTimeoutMs);
        }

        if (this.backendOpened) {
          this.backendOpened = false;
          try {
            await this.onClose();
          } catch (err) {
            errors.push(err);
          }
        }
      } finally {
        this._state = "closed";
      }

      if (errors.length === 1) {
        throw errors[0];
      }
      if (errors.length > 1) {
        throw new AggregateError(
          errors,
          `Failed to close device "${this.name}" and dependent device(s).`
        );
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
