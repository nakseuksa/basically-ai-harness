import { createGenericModelSpec } from "../generic/defaults.js";
import type { ModelSpec } from "../generic/types.js";
import { BUILTIN_MODEL_SPECS } from "./catalog.js";

/**
 * Registry of canonical logical models and their aliases.
 * Resolves any known alias to its canonical ModelSpec and synthesizes
 * a generic ModelSpec for unregistered/custom models.
 */
export class ModelRegistry {
  private readonly byCanonicalId = new Map<string, ModelSpec>();
  private readonly aliasToCanonical = new Map<string, string>();

  constructor(initialSpecs: readonly ModelSpec[] = BUILTIN_MODEL_SPECS) {
    for (const spec of initialSpecs) {
      this.register(spec);
    }
  }

  register(spec: ModelSpec): void {
    this.byCanonicalId.set(spec.canonicalId, spec);
    this.aliasToCanonical.set(spec.canonicalId, spec.canonicalId);
    for (const alias of spec.aliases) {
      this.aliasToCanonical.set(alias, spec.canonicalId);
    }
  }

  find(idOrAlias: string): ModelSpec | undefined {
    const canonical = this.aliasToCanonical.get(idOrAlias);
    if (!canonical) return undefined;
    return this.byCanonicalId.get(canonical);
  }

  resolve(idOrAlias: string): ModelSpec {
    return this.find(idOrAlias) ?? createGenericModelSpec(idOrAlias);
  }

  list(): readonly ModelSpec[] {
    return [...this.byCanonicalId.values()];
  }
}
