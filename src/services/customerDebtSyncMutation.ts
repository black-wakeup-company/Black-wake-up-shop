import type { Customer } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

export interface CustomerDebtSyncInput {
  storeId: string;
  actorUid: string;
  settlementId: string;
  amount: number;
  date: string;
  cashierName: string;
  customerBefore: Customer;
  customerAfter: Customer;
}

const withoutUndefined = (value: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/** Build an immutable, idempotent customer-debt settlement with a revision-checked snapshot. */
export const buildCustomerDebtSyncMutation = (input: CustomerDebtSyncInput): PendingSyncMutation => {
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();
  const settlementId = input.settlementId.trim();
  const { customerBefore: before, customerAfter: after } = input;

  if (!storeId || storeId.includes('/') || !actorUid || actorUid.includes('/')) {
    throw new Error('Boutique ou auteur invalide pour le règlement client.');
  }
  if (!settlementId || settlementId !== input.settlementId || settlementId.includes('/')) {
    throw new Error('Identifiant du règlement client invalide.');
  }
  if (!Number.isFinite(Date.parse(input.date)) || !input.cashierName.trim()) {
    throw new Error('Date ou caissier du règlement client invalide.');
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0 || input.amount > before.debtBalance) {
    throw new Error('Le montant du règlement doit être positif et ne pas dépasser la dette du client.');
  }
  const beforeRevision = before.revision ?? 0;
  const afterRevision = after.revision ?? 0;
  if (before.id !== after.id || !before.id.trim() || before.id.includes('/')
    || before.createdAt !== after.createdAt
    || !Number.isInteger(beforeRevision) || !Number.isInteger(afterRevision)
    || afterRevision !== beforeRevision + 1
    || after.debtBalance !== before.debtBalance - input.amount
    || after.totalSpent !== before.totalSpent
    || after.ordersCount !== before.ordersCount
    || after.loyaltyPoints !== before.loyaltyPoints
    || after.name !== before.name || after.phone !== before.phone
    || after.email !== before.email || after.address !== before.address
    || after.notes !== before.notes) {
    throw new Error('La nouvelle fiche client ne correspond pas au règlement de dette.');
  }

  const transaction = {
    id: settlementId,
    customerId: before.id,
    amount: input.amount,
    balanceBefore: before.debtBalance,
    balanceAfter: after.debtBalance,
    date: input.date,
    cashierName: input.cashierName,
    createdBy: actorUid
  };
  const payload: Record<string, unknown> = {
    id: settlementId,
    customerId: before.id,
    amount: input.amount,
    transaction,
    customerBefore: withoutUndefined({ ...before }),
    customerAfter: withoutUndefined({ ...after }),
    createdAt: input.date,
    createdBy: actorUid
  };

  return {
    id: `customer-debt-create:${settlementId}`,
    storeId,
    entity: 'customerDebtOperations',
    operation: 'create',
    documentId: settlementId,
    payload,
    createdAt: input.date,
    attempts: 0
  };
};
