import type { PurchaseOrder } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

const omitUndefined = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

export const buildPurchaseOrderSyncMutation = (input: {
  storeId: string; actorUid: string; order: PurchaseOrder;
}): PendingSyncMutation => {
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();
  const order = input.order;
  if (!storeId || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
  if (!actorUid || actorUid.includes('/')) throw new Error('Identifiant de l’auteur invalide.');
  if (!order.id || order.id !== order.id.trim() || order.id.includes('/')) throw new Error('Identifiant de commande invalide.');
  if (!order.supplierId?.trim() || order.supplierId.includes('/')) throw new Error('Fournisseur de commande invalide.');
  if (order.status !== 'ordered' || !Array.isArray(order.items) || order.items.length === 0 || order.items.length > 200) {
    throw new Error('Seules les commandes initiales valides peuvent être synchronisées.');
  }
  if (!Number.isFinite(Date.parse(order.orderDate)) || !Number.isFinite(Date.parse(order.createdAt))
    || !Number.isFinite(order.exchangeRateUsed) || order.exchangeRateUsed <= 0
    || !Number.isFinite(order.total) || order.total < 0 || !Number.isFinite(order.subtotal) || order.subtotal < 0) {
    throw new Error('Montants, taux ou dates de commande invalides.');
  }
  const items = order.items.map(item => {
    if (!item.productId?.trim() || item.productId.includes('/') || !Number.isSafeInteger(item.orderedQuantity)
      || item.orderedQuantity <= 0 || item.receivedQuantity !== 0 || !Number.isFinite(item.unitCost)
      || item.unitCost < 0 || !Number.isFinite(item.lineTotal) || item.lineTotal < 0
      || typeof item.productName !== 'string' || typeof item.sku !== 'string' || typeof item.unit !== 'string') {
      throw new Error('Ligne de commande fournisseur invalide.');
    }
    return omitUndefined({ ...item });
  });
  const cleanOrder = omitUndefined({ ...order, items });
  return {
    id: 'purchase-order-create:' + order.id, storeId, entity: 'purchaseOrderOperations',
    operation: 'create', documentId: order.id,
    payload: { id: order.id, order: cleanOrder, createdAt: order.createdAt, createdBy: actorUid },
    createdAt: order.createdAt, attempts: 0
  };
};
