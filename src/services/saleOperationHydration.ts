import type { Customer, Product, Sale } from '../types/boutique';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((out, key) => {
      out[key] = canonical((value as Record<string, unknown>)[key]);
      return out;
    }, {})
  : value;
const same = (left: unknown, right: unknown) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

/** Merge immutable remote sale operations without double-counting sales or customer balances. */
export const mergeSaleOperations = (
  input: { sales: Sale[]; customers: Customer[] },
  remote: unknown[]
): { sales: Sale[]; customers: Customer[] } => {
  const sales = [...input.sales];
  const customers = [...input.customers];

  for (const raw of remote) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Opération de vente distante invalide.');
    }
    const operation = raw as Record<string, unknown>;
    const sale = operation.sale as Sale;
    const before = operation.customerBefore as Customer | undefined;
    const after = operation.customerAfter as Customer | undefined;
    const movements = operation.stockMovements;
    if (typeof operation.id !== 'string' || operation.id !== operation.idempotencyKey && operation.idempotencyKey !== undefined
      || typeof operation.createdBy !== 'string' || !operation.createdBy
      || !sale || sale.syncId !== operation.id || sale.status !== 'complete'
      || !Array.isArray(sale.items) || sale.items.length === 0
      || !Array.isArray(movements) || movements.length === 0
      || Boolean(before) !== Boolean(after)
      || (sale.paymentMethod === 'credit' && (!sale.customerId || !before || !after))
      || (before && (before.id !== sale.customerId || after?.id !== sale.customerId))) {
      throw new Error('Agrégat de vente distant incohérent.');
    }

    const existingSale = sales.find(item => item.syncId === sale.syncId);
    if (existingSale && !same(existingSale, sale)) {
      throw new Error('Conflit : cette vente existe déjà avec un contenu différent.');
    }
    if (!existingSale) sales.push(sale);

    if (after) {
      const index = customers.findIndex(item => item.id === after.id);
      if (index < 0) customers.push(after);
      else {
        const localRevision = customers[index].revision ?? 0;
        const remoteRevision = after.revision ?? 0;
        if (remoteRevision > localRevision) customers[index] = after;
        else if (remoteRevision === localRevision && !same(customers[index], after)) {
          throw new Error('Conflit de révision sur la fiche client après synchronisation de la vente.');
        }
      }
    }
  }
  return { sales, customers };
};


/**
 * Refresh product stock snapshots from the tenant's remote catalog.
 * Higher remote revisions are authoritative; equal-revision divergence is
 * surfaced as a conflict, while newer local revisions are preserved for
 * pending offline operations.
 */
export const mergeRemoteProductSnapshots = (local: Product[], remote: Product[]): Product[] => {
  const products = [...local];
  const seenRemote = new Set<string>();
  for (const remoteProduct of remote) {
    if (!remoteProduct || typeof remoteProduct.id !== 'string' || !remoteProduct.id.trim()
      || !Number.isSafeInteger(remoteProduct.stockQuantity) || remoteProduct.stockQuantity < 0
      || !Number.isInteger(remoteProduct.revision ?? 0) || (remoteProduct.revision ?? 0) < 0
      || seenRemote.has(remoteProduct.id)) {
      throw new Error('Instantané produit distant invalide ou dupliqué.');
    }
    seenRemote.add(remoteProduct.id);
    const index = products.findIndex(product => product.id === remoteProduct.id);
    if (index < 0) {
      products.push(remoteProduct);
      continue;
    }
    const localRevision = products[index].revision ?? 0;
    const remoteRevision = remoteProduct.revision ?? 0;
    if (remoteRevision > localRevision) products[index] = remoteProduct;
    else if (remoteRevision === localRevision && !same(products[index], remoteProduct)) {
      throw new Error('Conflit de révision sur le produit ' + remoteProduct.id + '.');
    }
  }
  return products;
};
