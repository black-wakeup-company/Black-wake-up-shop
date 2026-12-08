import type { Sale, StockMovement } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

export interface SaleSyncIdentity {
  storeId: string;
  actorUid: string;
}

/**
 * Builds immutable, idempotent CREATE intents for a completed local sale.
 * This function deliberately does not enqueue or contact Firebase: callers
 * must persist the complete batch safely before starting remote delivery.
 */
export const buildSaleSyncMutations = (
  sale: Sale,
  identity: SaleSyncIdentity
): PendingSyncMutation[] => {
  const storeId = identity.storeId.trim();
  const actorUid = identity.actorUid.trim();
  if (!storeId || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
  if (!actorUid || actorUid.includes('/')) throw new Error('Identifiant du créateur invalide.');
  if (!sale.syncId || !sale.syncId.trim() || sale.syncId.includes('/')) {
    throw new Error('Identifiant technique de vente manquant ou invalide.');
  }
  if (!sale.date || !Number.isFinite(Date.parse(sale.date))) {
    throw new Error('Date de vente invalide.');
  }
  if (sale.status !== 'complete') {
    throw new Error('Seules les ventes terminées peuvent être préparées pour synchronisation.');
  }
  if (!Array.isArray(sale.items) || sale.items.length === 0) {
    throw new Error('Une vente sans article ne peut pas être synchronisée.');
  }

  const quantities = new Map<string, number>();
  for (const item of sale.items) {
    if (!item.productId || item.productId.trim() !== item.productId || item.productId.includes('/')) {
      throw new Error('Identifiant de produit invalide dans la vente.');
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Quantité vendue invalide.');
    }
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }

  const saleMutation: PendingSyncMutation = {
    id: `sale-create:${sale.syncId}`,
    storeId,
    entity: 'sales',
    operation: 'create',
    documentId: sale.syncId,
    payload: { ...sale },
    createdAt: sale.date,
    attempts: 0
  };

  const movementMutations = [...quantities.entries()].sort(([a], [b]) => a.localeCompare(b)).map(
    ([productId, quantity]): PendingSyncMutation => {
      const movement: StockMovement = {
        id: `sale-${sale.syncId}-${productId}`,
        productId,
        quantityDelta: -quantity,
        reason: 'sale',
        referenceId: sale.syncId,
        createdAt: sale.date,
        createdBy: actorUid
      };
      return {
        id: `stock-create:${movement.id}`,
        storeId,
        entity: 'stockMovements',
        operation: 'create',
        documentId: movement.id,
        payload: movement as unknown as Record<string, unknown>,
        createdAt: sale.date,
        attempts: 0
      };
    }
  );

  return [saleMutation, ...movementMutations];
};
