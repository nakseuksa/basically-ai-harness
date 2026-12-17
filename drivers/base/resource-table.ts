import { KernelError } from "../../lib/errno.js";
import type { DeviceState, ManagedDevice } from "./device.js";

export type ResourceOwnership = "owned" | "borrowed";

interface ResourceEntry {
  readonly name: string;
  readonly device: ManagedDevice;
  readonly rawDevice: ManagedDevice;
  readonly ownership: ResourceOwnership;
}

export interface ResourceSnapshot {
  readonly name: string;
  readonly kind: string;
  readonly ownership: ResourceOwnership;
  readonly state: DeviceState;
}

function createBorrowedDeviceProxy<T extends ManagedDevice>(device: T): T {
  return new Proxy(device, {
    get(target, prop) {
      if (prop === "close") {
        return async () => {
          throw new KernelError(
            "EPERM",
            `Security violation: cannot close borrowed device "${target.name}" (${target.kind}).`
          );
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * Per-task open device handle table (analogous to Linux files_struct).
 * - Distinguishes owned devices (closed in LIFO order on task exit) from
 *   borrowed devices (wrapped to prevent child close() revocation of parent handles).
 * - Rejects silent remount overwrites with -EBUSY to prevent device leaks & LIFO corruption.
 */
export class ResourceTable {
  private readonly entries = new Map<string, ResourceEntry>();

  mount(
    name: string,
    device: ManagedDevice,
    ownership: ResourceOwnership = "owned"
  ): void {
    if (this.entries.has(name)) {
      throw new KernelError(
        "EBUSY",
        `Resource "${name}" is already mounted. Unmount it before remounting.`
      );
    }
    const exposed =
      ownership === "borrowed" ? createBorrowedDeviceProxy(device) : device;
    this.entries.set(name, {
      name,
      device: exposed,
      rawDevice: device,
      ownership,
    });
  }

  get<T extends ManagedDevice = ManagedDevice>(name: string): T | undefined {
    return this.entries.get(name)?.device as T | undefined;
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  unmount(name: string): boolean {
    return this.entries.delete(name);
  }

  list(): readonly ResourceSnapshot[] {
    return [...this.entries.values()].map((e) => ({
      name: e.name,
      kind: e.rawDevice.kind,
      ownership: e.ownership,
      state: e.rawDevice.state,
    }));
  }

  /**
   * Borrow handles from a parent task without taking close ownership.
   * Borrowed handles reject direct .close() calls with -EPERM.
   */
  borrowFrom(parent: ResourceTable, names?: readonly string[]): void {
    const allowed = names ? new Set(names) : null;
    for (const [name, entry] of parent.entries.entries()) {
      if (allowed && !allowed.has(name)) continue;
      if (this.entries.has(name)) {
        throw new KernelError(
          "EBUSY",
          `Cannot borrow resource "${name}": name is already mounted in target ResourceTable.`
        );
      }
      this.entries.set(name, {
        name,
        device: createBorrowedDeviceProxy(entry.rawDevice),
        rawDevice: entry.rawDevice,
        ownership: "borrowed",
      });
    }
  }

  /**
   * Release all owned devices in LIFO order; individual close errors are
   * collected so every remaining owned device is still deterministically closed.
   */
  async releaseAll(): Promise<void> {
    const ordered = [...this.entries.values()].reverse();
    this.entries.clear();

    const errors: unknown[] = [];
    for (const entry of ordered) {
      if (entry.ownership !== "owned") {
        continue;
      }
      try {
        await entry.rawDevice.close();
      } catch (err) {
        errors.push(err);
      }
    }

    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(
        errors,
        `Failed to close ${errors.length} owned device(s).`
      );
    }
  }
}
