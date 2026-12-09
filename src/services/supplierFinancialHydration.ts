import type { SupplierLedgerEntry, SupplierPayment, SupplierRefund } from '../types/boutique';

export interface SupplierFinancialOperationDocument {
  id: string;
  operation: 'payment' | 'refund';
  supplierId: string;
  transaction: SupplierPayment | SupplierRefund;
  ledgerEntries: SupplierLedgerEntry[];
  createdAt: string;
  createdBy: string;
}

export interface SupplierFinancialCollections {
  payments: SupplierPayment[];
  refunds: SupplierRefund[];
  ledgerEntries: SupplierLedgerEntry[];
}

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>).sort().reduce<Record<string, unknown>>((result, key) => {
      result[key] = canonicalize((value as Record<string, unknown>)[key]);
      return result;
    }, {});
  }
  return value;
};

const sameValue = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

const assertRecord = (raw: unknown): SupplierFinancialOperationDocument => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Document financier fournisseur distant invalide.');
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.id.trim() || record.id.includes('/')
    || !['payment', 'refund'].includes(String(record.operation))
    || typeof record.supplierId !== 'string' || !record.supplierId.trim()
    || typeof record.createdBy !== 'string' || !record.createdBy.trim()
    || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))
    || !record.transaction || typeof record.transaction !== 'object' || Array.isArray(record.transaction)
    || !Array.isArray(record.ledgerEntries) || record.ledgerEntries.length === 0) {
    throw new Error('Identité ou structure de l’opération financière distante invalide.');
  }
  const transaction = record.transaction as Record<string, unknown>;
  const actorField = record.operation === 'payment' ? transaction.createdBy : transaction.receivedBy;
  if (transaction.id !== record.id || transaction.supplierId !== record.supplierId
    || typeof transaction.date !== 'string' || !Number.isFinite(Date.parse(transaction.date))
    || typeof actorField !== 'string' || !actorField.trim()
    || !Number.isFinite(transaction.amount) || Number(transaction.amount) <= 0
    || !Number.isFinite(transaction.amountFC) || Number(transaction.amountFC) <= 0
    || !Number.isFinite(transaction.exchangeRateUsed) || Number(transaction.exchangeRateUsed) <= 0) {
    throw new Error('Transaction financière distante incohérente.');
  }

  const ledgerIds = new Set<string>();
  for (const rawEntry of record.ledgerEntries) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      throw new Error('Écriture du grand livre distante invalide.');
    }
    const entry = rawEntry as Record<string, unknown>;
    if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.includes('/')
      || ledgerIds.has(entry.id) || entry.supplierId !== record.supplierId
      || entry.sourceId !== record.id
      || (record.operation === 'payment' ? entry.type !== 'payment' : entry.type !== 'supplier_refund')
      || typeof entry.createdBy !== 'string' || !entry.createdBy.trim()
      || typeof entry.date !== 'string' || !Number.isFinite(Date.parse(entry.date))
      || !Number.isFinite(entry.amountFC) || Number(entry.amountFC) <= 0
      || !Number.isFinite(entry.balanceDeltaFC)
      || !Number.isFinite(entry.exchangeRateUsed) || Number(entry.exchangeRateUsed) <= 0) {
      throw new Error('Écriture du grand livre distante incohérente.');
    }
    ledgerIds.add(entry.id);
  }

  return record as unknown as SupplierFinancialOperationDocument;
};

/**
 * Union remote immutable aggregates with local records. Matching identities
 * are idempotent; divergent payloads are hard conflicts and are never resolved
 * by choosing one side silently.
 */
export const mergeSupplierFinancialOperations = (
  local: SupplierFinancialCollections,
  remote: unknown[]
): SupplierFinancialCollections => {
  const payments = [...local.payments];
  const refunds = [...local.refunds];
  const ledgerEntries = [...local.ledgerEntries];
  const paymentById = new Map(payments.map(item => [item.id, item]));
  const refundById = new Map(refunds.map(item => [item.id, item]));
  const ledgerById = new Map(ledgerEntries.map(item => [item.id, item]));

  for (const raw of remote) {
    const operation = assertRecord(raw);
    const transaction = operation.transaction;
    const target = operation.operation === 'payment' ? paymentById : refundById;
    const existing = target.get(operation.id);
    if (existing && !sameValue(existing, transaction)) {
      throw new Error(`Conflit financier : la transaction locale ${operation.id} diffère de la copie distante.`);
    }
    if (!existing) {
      if (operation.operation === 'payment') payments.push(transaction as SupplierPayment);
      else refunds.push(transaction as SupplierRefund);
      target.set(operation.id, transaction as never);
    }

    for (const entry of operation.ledgerEntries) {
      const existingEntry = ledgerById.get(entry.id);
      if (existingEntry && !sameValue(existingEntry, entry)) {
        throw new Error(`Conflit de grand livre : l’écriture ${entry.id} diffère de la copie distante.`);
      }
      if (!existingEntry) {
        ledgerEntries.push(entry);
        ledgerById.set(entry.id, entry);
      }
    }
  }

  payments.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  refunds.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  ledgerEntries.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
  return { payments, refunds, ledgerEntries };
};
