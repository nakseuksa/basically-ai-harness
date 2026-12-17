import type { SupplyDeclaration } from "../arch/index.js";

/**
 * Bidirectional M:N registry mapping canonical models <-> hosting providers.
 * - O(1) lookup of all providers supplying a canonical model (1 Model -> N Providers).
 * - O(1) lookup of all models supplied by a provider (1 Provider -> N Models).
 * - Reverse lookup by (providerId, wireModelId) to recover canonical model identity.
 */
export class SupplyRegistry {
  private readonly byModel = new Map<string, Map<string, SupplyDeclaration>>();
  private readonly byProvider = new Map<string, Map<string, SupplyDeclaration>>();

  register(supply: SupplyDeclaration): void {
    const modelMap = this.byModel.get(supply.canonicalModelId) ?? new Map();
    modelMap.set(supply.providerId, supply);
    this.byModel.set(supply.canonicalModelId, modelMap);

    const providerMap = this.byProvider.get(supply.providerId) ?? new Map();
    providerMap.set(supply.canonicalModelId, supply);
    this.byProvider.set(supply.providerId, providerMap);
  }

  registerAll(supplies: readonly SupplyDeclaration[]): void {
    for (const supply of supplies) {
      this.register(supply);
    }
  }

  remove(canonicalModelId: string, providerId: string): boolean {
    const removedModel =
      this.byModel.get(canonicalModelId)?.delete(providerId) ?? false;
    const removedProvider =
      this.byProvider.get(providerId)?.delete(canonicalModelId) ?? false;
    return removedModel || removedProvider;
  }

  findSupply(
    canonicalModelId: string,
    providerId: string
  ): SupplyDeclaration | undefined {
    return this.byModel.get(canonicalModelId)?.get(providerId);
  }

  findByWireModelId(
    providerId: string,
    wireModelId: string
  ): SupplyDeclaration | undefined {
    const providerMap = this.byProvider.get(providerId);
    if (!providerMap) return undefined;
    for (const supply of providerMap.values()) {
      if (supply.wireModelId === wireModelId) {
        return supply;
      }
    }
    return undefined;
  }

  getSuppliesForModel(canonicalModelId: string): readonly SupplyDeclaration[] {
    const modelMap = this.byModel.get(canonicalModelId);
    return modelMap ? [...modelMap.values()] : [];
  }

  getSuppliesForProvider(providerId: string): readonly SupplyDeclaration[] {
    const providerMap = this.byProvider.get(providerId);
    return providerMap ? [...providerMap.values()] : [];
  }

  listAll(): readonly SupplyDeclaration[] {
    const all: SupplyDeclaration[] = [];
    for (const modelMap of this.byModel.values()) {
      all.push(...modelMap.values());
    }
    return all;
  }
}
