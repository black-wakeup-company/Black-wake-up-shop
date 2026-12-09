import type { Customer } from '../types/boutique';

const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((out, key) => {
      out[key] = canonical((value as Record<string, unknown>)[key]);
      return out;
    }, {})
  : value;
const same = (left: unknown, right: unknown) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));

/** Merge immutable debt settlements without replaying the balance deduction. */
export const mergeCustomerDebtOperations = (
  localCustomers: Customer[],
  remote: unknown[]
): Customer[] => {
  const customers = [...localCustomers];
  for (const raw of remote) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Opération de règlement client distante invalide.');
    }
    const operation = raw as Record<string, unknown>;
    const before = operation.customerBefore as Customer | undefined;
    const after = operation.customerAfter as Customer | undefined;
    const transaction = operation.transaction as Record<string, unknown> | undefined;
    if (typeof operation.id !== 'string' || !operation.id.trim()
      || typeof operation.createdBy !== 'string' || !operation.createdBy.trim()
      || typeof operation.createdAt !== 'string' || !Number.isFinite(Date.parse(operation.createdAt))
      || !before || !after || !transaction || transaction.id !== operation.id
      || transaction.customerId !== before.id || after.id !== before.id
      || !Number.isFinite(transaction.amount) || Number(transaction.amount) <= 0
      || transaction.balanceBefore !== before.debtBalance
      || transaction.balanceAfter !== after.debtBalance
      || before.debtBalance - Number(transaction.amount) !== after.debtBalance
      || (after.revision ?? 0) !== (before.revision ?? 0) + 1) {
      throw new Error('Agrégat de règlement client distant incohérent.');
    }
    const index = customers.findIndex(customer => customer.id === after.id);
    if (index < 0) {
      customers.push(after);
      continue;
    }
    const localRevision = customers[index].revision ?? 0;
    const remoteRevision = after.revision ?? 0;
    if (remoteRevision > localRevision) customers[index] = after;
    else if (remoteRevision === localRevision && !same(customers[index], after)) {
      throw new Error('Conflit de révision sur le solde client après règlement.');
    }
  }
  return customers;
};
