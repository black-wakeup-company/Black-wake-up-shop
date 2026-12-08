import type { Sale } from '../types/boutique';
import { syncOutbox } from './syncOutbox';
import { buildSaleSyncMutations } from './saleSyncMutations';

/**
 * Durably records a completed sale and all corresponding stock events in one
 * local IndexedDB transaction. No network request is performed here.
 */
export const enqueueCompletedSale = async (
  sale: Sale,
  identity: { storeId: string; actorUid: string }
): Promise<number> => {
  const mutations = buildSaleSyncMutations(sale, identity);
  await syncOutbox.enqueueBatch(mutations);
  return mutations.length;
};
