import type { Product, PurchaseOrder, PurchaseReceipt, SupplierLedgerEntry } from '../types/boutique';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((out, key) => { out[key] = canonical((value as Record<string, unknown>)[key]); return out; }, {})
  : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export const mergePurchaseReceiptOperations = (input: {
  products: Product[]; orders: PurchaseOrder[]; receipts: PurchaseReceipt[]; ledger: SupplierLedgerEntry[];
}, remote: unknown[]) => {
  const products = [...input.products], orders = [...input.orders], receipts = [...input.receipts], ledger = [...input.ledger];
  for (const raw of remote) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Événement de réception distant invalide.');
    const op = raw as Record<string, unknown>;
    const receipt = op.receipt as PurchaseReceipt, order = op.order as PurchaseOrder;
    const productSnapshots = op.products as Product[], entry = op.ledgerEntry as SupplierLedgerEntry;
    if (typeof op.id !== 'string' || op.id !== op.idempotencyKey || typeof op.createdBy !== 'string'
      || !op.createdBy || !receipt || receipt.idempotencyKey !== op.id || !order || !order.id
      || receipt.purchaseOrderId !== order.id || !Array.isArray(receipt.items) || receipt.items.length === 0
      || !Array.isArray(productSnapshots) || productSnapshots.length === 0 || !entry
      || entry.sourceId !== receipt.id || entry.supplierId !== receipt.supplierId) {
      throw new Error('Événement de réception distant incohérent.');
    }
    const existingReceipt = receipts.find(item => item.idempotencyKey === receipt.idempotencyKey);
    if (existingReceipt && !same(existingReceipt, receipt)) throw new Error('Conflit sur une clé de réception déjà utilisée.');
    if (!existingReceipt) receipts.push(receipt);

    const localOrder = orders.find(item => item.id === order.id);
    if (!localOrder) orders.push(order);
    else {
      const localQuantities = new Map(localOrder.items.map(item => [item.productId, item.receivedQuantity]));
      const remoteQuantities = new Map(order.items.map(item => [item.productId, item.receivedQuantity]));
      const remoteAhead = [...remoteQuantities].some(([id, q]) => q > (localQuantities.get(id) ?? -1));
      const localAhead = [...localQuantities].some(([id, q]) => q > (remoteQuantities.get(id) ?? -1));
      if (remoteAhead && localAhead) throw new Error('Conflit de progression entre réceptions locales et distantes.');
      if (remoteAhead) orders[orders.findIndex(item => item.id === order.id)] = order;
    }

    for (const remoteProduct of productSnapshots) {
      const index = products.findIndex(item => item.id === remoteProduct.id);
      if (index < 0) products.push(remoteProduct);
      else {
        const local = products[index], localRevision = local.revision ?? 0, remoteRevision = remoteProduct.revision ?? 0;
        if (remoteRevision > localRevision) products[index] = remoteProduct;
        else if (remoteRevision === localRevision && !same(local, remoteProduct)) {
          throw new Error('Conflit de stock sur un produit reçu : ' + remoteProduct.id);
        }
      }
    }
    const existingEntry = ledger.find(item => item.id === entry.id);
    if (existingEntry && !same(existingEntry, entry)) throw new Error('Conflit sur une écriture fournisseur.');
    if (!existingEntry) ledger.push(entry);
  }
  return { products, orders, receipts, ledger };
};
