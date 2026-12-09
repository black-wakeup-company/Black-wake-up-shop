import type { PurchaseOrder, PurchaseReceipt, Product, SupplierLedgerEntry } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

const clean = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

export const buildPurchaseReceiptSyncMutation = (input: {
  storeId: string; actorUid: string; receipt: PurchaseReceipt; order: PurchaseOrder;
  products: Product[]; ledgerEntry: SupplierLedgerEntry;
}): PendingSyncMutation => {
  const { receipt, order, products, ledgerEntry } = input;
  const storeId = input.storeId.trim(), actorUid = input.actorUid.trim();
  if (!storeId || storeId.includes('/') || !actorUid || actorUid.includes('/')) throw new Error('Boutique ou auteur invalide pour la réception.');
  if (!receipt.id || receipt.id.includes('/') || !receipt.idempotencyKey || receipt.idempotencyKey.includes('/')
    || receipt.purchaseOrderId !== order.id || receipt.supplierId !== order.supplierId
    || ledgerEntry.sourceId !== receipt.id || ledgerEntry.supplierId !== order.supplierId
    || ledgerEntry.purchaseOrderId !== order.id || !Array.isArray(receipt.items) || receipt.items.length === 0
    || !Array.isArray(products) || products.length === 0) throw new Error('Agrégat de réception fournisseur incohérent.');
  if (!Number.isFinite(Date.parse(receipt.receivedAt)) || !Number.isFinite(order.exchangeRateUsed)
    || order.exchangeRateUsed <= 0 || !['partially_received', 'received'].includes(order.status)) {
    throw new Error('État ou date de réception invalide.');
  }
  const seen = new Set<string>();
  for (const item of receipt.items) {
    if (!item.productId || item.productId.includes('/') || seen.has(item.productId)
      || !Number.isSafeInteger(item.quantityReceived) || item.quantityReceived <= 0
      || !Number.isFinite(item.unitCostFC) || item.unitCostFC < 0
      || !Number.isFinite(item.lineTotalFC) || item.lineTotalFC < 0) throw new Error('Ligne de réception invalide.');
    seen.add(item.productId);
  }
  const payload = {
    id: receipt.idempotencyKey,
    idempotencyKey: receipt.idempotencyKey,
    receipt: clean({ ...receipt }),
    order: clean({ ...order, items: order.items.map(item => clean({ ...item })) }),
    products: products.map(product => clean({ ...product })),
    ledgerEntry: clean({ ...ledgerEntry }),
    createdAt: receipt.receivedAt,
    createdBy: actorUid
  };
  return {
    id: 'purchase-receipt-operation:' + receipt.idempotencyKey,
    storeId, entity: 'purchaseReceiptOperations', operation: 'create',
    documentId: receipt.idempotencyKey, payload,
    createdAt: receipt.receivedAt, attempts: 0
  };
};
