import type { SupplierLedgerEntry, SupplierPayment, SupplierRefund } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

export type SupplierFinancialTransaction = SupplierPayment | SupplierRefund;

const omitUndefined = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

export interface SupplierFinancialSyncInput {
  storeId: string;
  actorUid: string;
  operation: 'payment' | 'refund';
  transaction: SupplierFinancialTransaction;
  ledgerEntries: SupplierLedgerEntry[];
}

/**
 * One immutable cloud document represents the complete financial operation.
 * Keeping the transaction and all ledger rows in one Firestore document makes
 * remote creation atomic and naturally idempotent under the sync adapter.
 */
export const buildSupplierFinancialSyncMutation = (
  input: SupplierFinancialSyncInput
): PendingSyncMutation => {
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();
  if (!storeId || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
  if (!actorUid || actorUid.includes('/')) throw new Error('Identifiant de l’auteur invalide.');

  const transaction = input.transaction;
  const transactionId = transaction?.id;
  if (typeof transactionId !== 'string' || !transactionId.trim()
    || transactionId !== transactionId.trim() || transactionId.includes('/')) {
    throw new Error('Identifiant de transaction fournisseur invalide.');
  }
  if (input.operation === 'payment') {
    if (!('createdBy' in transaction) || typeof transaction.createdBy !== 'string' || !transaction.createdBy.trim()) {
      throw new Error('Auteur du paiement manquant.');
    }
  } else if (!('receivedBy' in transaction) || typeof transaction.receivedBy !== 'string' || !transaction.receivedBy.trim()) {
    throw new Error('Réceptionnaire du remboursement manquant.');
  }
  if (!transaction.supplierId?.trim() || transaction.supplierId.includes('/')) {
    throw new Error('Identifiant du fournisseur invalide.');
  }
  if (!Number.isFinite(Date.parse(transaction.date))) throw new Error('Date de transaction invalide.');
  if (!Number.isFinite(transaction.amount) || transaction.amount <= 0
    || !Number.isFinite(transaction.amountFC) || transaction.amountFC <= 0
    || !Number.isFinite(transaction.exchangeRateUsed) || transaction.exchangeRateUsed <= 0) {
    throw new Error('Montants ou taux de change invalides.');
  }
  if (!Array.isArray(input.ledgerEntries) || input.ledgerEntries.length === 0) {
    throw new Error('Le grand livre doit contenir au moins une écriture.');
  }

  const seen = new Set<string>();
  for (const entry of input.ledgerEntries) {
    if (!entry.id?.trim() || entry.id !== entry.id.trim() || entry.id.includes('/') || seen.has(entry.id)) {
      throw new Error('Identifiant d’écriture comptable invalide ou dupliqué.');
    }
    seen.add(entry.id);
    if (entry.supplierId !== transaction.supplierId || entry.sourceId !== transactionId) {
      throw new Error('Une écriture comptable ne correspond pas à la transaction fournisseur.');
    }
    if (typeof entry.createdBy !== 'string' || !entry.createdBy.trim() || !Number.isFinite(entry.balanceDeltaFC)
      || !Number.isFinite(entry.amountFC) || entry.amountFC <= 0
      || !Number.isFinite(entry.exchangeRateUsed) || entry.exchangeRateUsed <= 0
      || !Number.isFinite(Date.parse(entry.date))) {
      throw new Error('Contenu d’une écriture comptable invalide.');
    }
    if (input.operation === 'payment' && entry.type !== 'payment') {
      throw new Error('Type d’écriture incompatible avec un paiement fournisseur.');
    }
    if (input.operation === 'refund' && entry.type !== 'supplier_refund') {
      throw new Error('Type d’écriture incompatible avec un remboursement fournisseur.');
    }
  }

  const payload: Record<string, unknown> = {
    id: transactionId,
    operation: input.operation,
    supplierId: transaction.supplierId,
    transaction: omitUndefined({ ...transaction } as unknown as Record<string, unknown>),
    ledgerEntries: input.ledgerEntries.map(entry => omitUndefined({ ...entry } as unknown as Record<string, unknown>)),
    createdAt: transaction.date,
    createdBy: actorUid
  };

  return {
    id: `supplier-financial-create:${transactionId}`,
    storeId,
    entity: 'supplierFinancialOperations',
    operation: 'create',
    documentId: transactionId,
    payload,
    createdAt: transaction.date,
    attempts: 0
  };
};
