import type { Customer, Product } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

type SyncableNewRecord = Product | Customer;

/** Builds a create-only outbox intent for a newly created product or customer. */
export const buildCatalogCreateMutation = (
  storeId: string,
  entity: 'products' | 'customers',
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
