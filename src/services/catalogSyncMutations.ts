import type { Customer, Product, Supplier } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

type SyncableNewRecord = Product | Customer | Supplier;

/** Builds a create-only outbox intent for a newly created product, customer, or supplier. */
export const buildCatalogCreateMutation = (
  storeId: string,
  entity: 'products' | 'customers' | 'suppliers',
  record: SyncableNewRecord
): PendingSyncMutation => {
  const normalizedStoreId = storeId.trim();
  if (!normalizedStoreId || normalizedStoreId.includes('/')) {
    throw new Error('Identifiant de boutique invalide.');
  }
  if (!record.id || record.id !== record.id.trim() || record.id.includes('/')) {
    throw new Error('Identifiant de document invalide.');
  }
  if (!record.createdAt || !Number.isFinite(Date.parse(record.createdAt))) {
    throw new Error('Date de création invalide.');
  }
  return {
    id: entity + '-create:' + record.id,
    storeId: normalizedStoreId,
    entity,
    operation: 'create',
    documentId: record.id,
    payload: { ...record },
    createdAt: record.createdAt,
    attempts: 0
  };
};

/** Builds a revision-checked update intent; revision zero supports legacy documents. */
export const buildCatalogUpdateMutation = (
  storeId: string,
  entity: 'products' | 'customers' | 'suppliers',
  record: SyncableNewRecord,
  expectedRevision: number,
  baseRecord: SyncableNewRecord
): PendingSyncMutation => {
  const normalizedStoreId = storeId.trim();
  if (!normalizedStoreId || normalizedStoreId.includes('/')) {
    throw new Error('Identifiant de boutique invalide.');
  }
  if (!record.id || record.id !== record.id.trim() || record.id.includes('/')) {
    throw new Error('Identifiant de document invalide.');
  }
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('Révision attendue invalide.');
  }
  if (baseRecord.id !== record.id || (baseRecord.revision ?? 0) !== expectedRevision) {
    throw new Error('L’état de référence ne correspond pas à la révision attendue.');
  }
  return {
    id: entity + '-update:' + record.id + ':' + String(expectedRevision + 1).padStart(10, '0'),
    storeId: normalizedStoreId,
    entity,
    operation: 'update',
    documentId: record.id,
    expectedRevision,
    basePayload: { ...baseRecord },
    payload: { ...record },
    createdAt: new Date().toISOString(),
    attempts: 0
  };
};
