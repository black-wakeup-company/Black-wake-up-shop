/**
 * Returns the isolated browser-storage prefix for one authenticated boutique.
 * Reject path separators so an identifier cannot escape its tenant namespace.
 */
export const getTenantStoragePrefix = (storeId: string): string => {
  const normalized = storeId.trim();
  if (!normalized || normalized.includes('/')) {
    throw new Error('Identifiant de boutique invalide.');
  }
  return `boutiquepro:store:${normalized}:`;
};

/**
 * Returns the localStorage key for a boutique.
 * Tenant data is isolated by the authenticated owner's stable store ID.
 * Without a tenant ID, the exact legacy key is retained for explicit migration.
 */
export const getScopedStorageKey = (key: string, storeId?: string, legacyKey = key): string =>
  storeId ? `${getTenantStoragePrefix(storeId)}${key.toLowerCase()}:v1` : legacyKey;

/** True only for keys inside the exact namespace of the supplied boutique. */
export const isTenantStorageKey = (key: string, storeId: string): boolean =>
  key.startsWith(getTenantStoragePrefix(storeId));
