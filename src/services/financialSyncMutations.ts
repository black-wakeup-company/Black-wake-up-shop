import type { CashSession, Expense } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

type FinancialRecord = Expense | CashSession;
type FinancialEntity = 'expenses' | 'cashSessions';

const validateIdentity = (storeId: string, record: FinancialRecord): void => {
  if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
  if (!record.id.trim() || record.id !== record.id.trim() || record.id.includes('/')) {
    throw new Error('Identifiant financier invalide.');
  }
};

const validateRecord = (entity: FinancialEntity, record: FinancialRecord): void => {
  if (entity === 'expenses') {
    const expense = record as Expense;
    if (!Number.isFinite(expense.amount) || expense.amount <= 0
      || !expense.title.trim() || !Number.isFinite(Date.parse(expense.date))
      || !['especes', 'carte', 'mobile_money', 'virement', 'credit'].includes(expense.paymentMethod)) {
      throw new Error('Données de dépense invalides.');
    }
  } else {
    const session = record as CashSession;
    if (!Number.isFinite(session.openingAmount) || session.openingAmount < 0
      || !Number.isFinite(Date.parse(session.openedAt))
      || !session.cashierName.trim() || !['open', 'closed'].includes(session.status)
      || (session.status === 'closed' && (!session.closedAt || !Number.isFinite(Date.parse(session.closedAt))
        || !Number.isFinite(session.closingAmountExpected) || !Number.isFinite(session.closingAmountActual)))) {
      throw new Error('Données de session de caisse invalides.');
    }
  }
};

export const buildFinancialCreateMutation = (
  storeId: string, entity: FinancialEntity, record: FinancialRecord
): PendingSyncMutation => {
  validateIdentity(storeId, record);
  validateRecord(entity, record);
  const createdAt = entity === 'expenses' ? (record as Expense).date : (record as CashSession).openedAt;
  return {
    id: entity + '-create:' + record.id, storeId, entity, operation: 'create',
    documentId: record.id, payload: { ...record, revision: 0 }, createdAt, attempts: 0
  };
};

export const buildFinancialUpdateMutation = (
  storeId: string, entity: FinancialEntity, record: FinancialRecord, baseRecord: FinancialRecord
): PendingSyncMutation => {
  validateIdentity(storeId, record);
  validateRecord(entity, record);
  if (baseRecord.id !== record.id) throw new Error('La référence financière ne correspond pas au document.');
  const expectedRevision = baseRecord.revision ?? 0;
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new Error('Révision financière invalide.');
  return {
    id: entity + '-update:' + record.id + ':' + String(expectedRevision + 1).padStart(10, '0'),
    storeId, entity, operation: 'update', documentId: record.id,
    expectedRevision, basePayload: { ...baseRecord, revision: expectedRevision },
    payload: { ...record, revision: expectedRevision + 1 },
    createdAt: new Date().toISOString(), attempts: 0
  };
};

export const buildFinancialDeleteMutation = (
  storeId: string, entity: FinancialEntity, record: FinancialRecord
): PendingSyncMutation => {
  validateIdentity(storeId, record);
  return {
    id: entity + '-delete:' + record.id + ':' + String(record.revision ?? 0),
    storeId, entity, operation: 'delete', documentId: record.id,
    basePayload: { ...record, revision: record.revision ?? 0 },
    createdAt: new Date().toISOString(), attempts: 0
  };
};
