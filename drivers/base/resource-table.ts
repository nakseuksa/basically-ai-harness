import type { DeviceState, ManagedDevice } from "./device.js";

export type ResourceOwnership = "owned" | "borrowed";

interface ResourceEntry {
  readonly name: string;
  readonly device: ManagedDevice;
  readonly ownership: ResourceOwnership;
}

export interface ResourceSnapshot {
  readonly name: string;
  readonly kind: string;
  readonly ownership: ResourceOwnership;
  readonly state: DeviceState;
}

/**
 * Per-task open device handle table (analogous to Linux files_struct).
 * Distinguishes owned devices (closed in LIFO order on task exit) from
 * borrowed devices (inherited read-only/shared from parent, never closed by child).
 */
export class ResourceTable {
  private readonly entries = new Map<string, ResourceEntry>();

  mount(
    name: string,
    device: ManagedDevice,
    ownership: ResourceOwnership = "owned"
  ): void {
    this.entries.set(name, { name, device, ownership });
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
      kind: e.device.kind,
      ownership: e.ownership,
      state: e.device.state,
    }));
  }

  /**
   * Borrow handles from a parent task without taking close ownership.
   */
  borrowFrom(parent: ResourceTable, names?: readonly string[]): void {
    const allowed = names ? new Set(names) : null;
    for (const [name, entry] of parent.entries.entries()) {
      if (allowed && !allowed.has(name)) continue;
      this.entries.set(name, {
        name,
        device: entry.device,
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
        await entry.device.close();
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
