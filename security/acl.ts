export type Capability =
  | "fs:read"
  | "fs:write"
  | "net:read"
  | "net:write"
  | "db:read"
  | "db:write"
  | "task:delegate";

export type CapabilityMask = ReadonlySet<Capability>;

export const ALL_CAPABILITIES: CapabilityMask = new Set<Capability>([
  "fs:read",
  "fs:write",
  "net:read",
  "net:write",
  "db:read",
  "db:write",
  "task:delegate",
]);

export const READ_ONLY_CAPABILITIES: CapabilityMask = new Set<Capability>([
  "fs:read",
  "net:read",
  "db:read",
]);

export function createCapabilityMask(
  caps: Iterable<Capability>
): CapabilityMask {
  return new Set<Capability>(caps);
}

/**
 * POSIX ACL_MASK monotonic attenuation: child effective capabilities are
 * strictly the intersection of parent capabilities and requested mask.
 */
export function attenuateCapabilities(
  parent: CapabilityMask,
  mask: CapabilityMask
): CapabilityMask {
  const result = new Set<Capability>();
  for (const cap of parent) {
    if (mask.has(cap)) {
      result.add(cap);
    }
  }
  return result;
}

export function hasCapabilities(
  held: CapabilityMask,
  required?: readonly Capability[]
): { ok: true } | { ok: false; missing: Capability[] } {
  if (!required || required.length === 0) {
    return { ok: true };
  }
  const missing = required.filter((cap) => !held.has(cap));
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}
