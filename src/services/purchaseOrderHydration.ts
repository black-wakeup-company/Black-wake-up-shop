import type { PurchaseOrder } from '../types/boutique';

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') return Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((result, key) => {
      result[key] = canonicalize((value as Record<string, unknown>)[key]); return result;
    }, {});
  return value;
};
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));

const validate = (raw: unknown): PurchaseOrder => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Snapshot de commande fournisseur invalide.');
  const record = raw as Record<string, unknown>;
  const order = record.order as Record<string, unknown> | undefined;
  if (typeof record.id !== 'string' || !record.id.trim() || record.id.includes('/')
    || record.id !== order?.id || typeof record.createdBy !== 'string' || !record.createdBy.trim()
    || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))
    || !order || order.status !== 'ordered' || typeof order.supplierId !== 'string'
    || !order.supplierId.trim() || !Array.isArray(order.items) || order.items.length === 0
    || !Number.isFinite(order.exchangeRateUsed) || Number(order.exchangeRateUsed) <= 0
    || !Number.isFinite(order.total) || Number(order.total) < 0) {
    throw new Error('Identité ou contenu du snapshot de commande fournisseur invalide.');
  }
  return order as unknown as PurchaseOrder;
};

/** Merge immutable creation snapshots without replacing local receipt progress. */
export const mergePurchaseOrderOperations = (local: PurchaseOrder[], remote: unknown[]): PurchaseOrder[] => {
  const merged = [...local];
  const byId = new Map(merged.map(order => [order.id, order]));
  for (const raw of remote) {
    const incoming = validate(raw);
    const existing = byId.get(incoming.id);
    if (!existing) { merged.push(incoming); byId.set(incoming.id, incoming); continue; }
    const immutable = (order: PurchaseOrder) => ({
      id: order.id, supplierId: order.supplierId, supplierName: order.supplierName,
      orderDate: order.orderDate, currency: order.currency, exchangeRateUsed: order.exchangeRateUsed,
      items: order.items.map(item => ({
        productId: item.productId, productName: item.productName, sku: item.sku,
        unit: item.unit, orderedQuantity: item.orderedQuantity, unitCost: item.unitCost, lineTotal: item.lineTotal
      })),
      subtotal: order.subtotal, total: order.total, createdAt: order.createdAt, createdBy: order.createdBy
    });
    if (!same(immutable(existing), immutable(incoming))) {
      throw new Error(`Conflit de commande fournisseur : ${incoming.id} possède des conditions commerciales différentes.`);
    }
    // Keep the local order, which may already contain a partially received status.
  }
  return merged.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
};
