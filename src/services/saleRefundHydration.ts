import type { Customer, Sale } from '../types/boutique';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((out, key) => {
      out[key] = canonical((value as Record<string, unknown>)[key]);
      return out;
    }, {})
  : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Merge immutable refund events without repeating customer or stock adjustments. */
export const mergeSaleRefundOperations = (
  input: { sales: Sale[]; customers: Customer[] },
  remote: unknown[]
): { sales: Sale[]; customers: Customer[] } => {
  const sales = [...input.sales];
  const customers = [...input.customers];
  for (const raw of remote) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Événement de remboursement distant invalide.');
    }
    const event = raw as Record<string, unknown>;
    const before = event.saleBefore as Sale | undefined;
    const after = event.saleAfter as Sale | undefined;
    const customerAfter = event.customerAfter as Customer | undefined;
    const movements = event.stockMovements;
    if (typeof event.id !== 'string' || !event.id.trim()
      || typeof event.createdBy !== 'string' || !event.createdBy.trim()
      || typeof event.createdAt !== 'string' || !Number.isFinite(Date.parse(event.createdAt))
      || !before || !after || before.status !== 'complete' || after.status !== 'refunded'
      || after.refundOperationId !== event.id
      || (before.syncId || before.id) !== event.saleId
      || (after.syncId || after.id) !== event.saleId
      || !Array.isArray(movements) || movements.length === 0
      || Boolean(event.customerBefore) !== Boolean(customerAfter)
      || (before.paymentMethod === 'credit' && !event.customerBefore)) {
      throw new Error('Agrégat de remboursement distant incohérent.');
    }
    const saleIndex = sales.findIndex(sale => (sale.syncId || sale.id) === event.saleId);
    if (saleIndex < 0) sales.push(after);
    else {
      if (!same(sales[saleIndex], before) && !same(sales[saleIndex], after)) {
        if (sales[saleIndex].status !== 'refunded') {
          throw new Error('Conflit : la vente locale a changé depuis le remboursement distant.');
        }
      }
      sales[saleIndex] = after;
    }
    if (customerAfter) {
      const customerBefore = event.customerBefore as Customer;
      if (customerAfter.id !== customerBefore.id
        || customerAfter.revision !== (customerBefore.revision ?? 0) + 1) {
        throw new Error('Instantané client invalide dans le remboursement distant.');
      }
      const index = customers.findIndex(customer => customer.id === customerAfter.id);
      if (index < 0) customers.push(customerAfter);
      else {
        const localRevision = customers[index].revision ?? 0;
        const remoteRevision = customerAfter.revision ?? 0;
        if (remoteRevision > localRevision) customers[index] = customerAfter;
        else if (remoteRevision === localRevision && !same(customers[index], customerAfter)) {
          throw new Error('Conflit de révision sur la fiche client après remboursement.');
        }
      }
    }
  }
  return { sales, customers };
};
