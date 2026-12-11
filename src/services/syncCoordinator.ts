import type { PendingSyncMutation, SyncEntity, SyncOperation } from './syncOutbox';
import { syncOutbox } from './syncOutbox';

export type SyncRole = 'owner' | 'manager' | 'cashier';

export interface SyncActor {
  uid: string;
  emailVerified: boolean;
  storeId: string;
  role: SyncRole;
  active: boolean;
}

export interface SyncAdapter {
  /**
   * Must apply one mutation idempotently using mutation.id as its idempotency
   * key. It must reject conflicting creates/updates rather than overwrite data.
   * The Firebase adapter applies this contract with Firestore transactions.
   */
  apply(mutation: PendingSyncMutation, actor: SyncActor): Promise<void>;
}

export interface SyncOutboxPort {
  listPending(storeId: string): Promise<PendingSyncMutation[]>;
  recordFailure(storeId: string, id: string, error: unknown): Promise<void>;
  recordConflict(storeId: string, id: string, error: unknown): Promise<void>;
  acknowledge(storeId: string, id: string): Promise<void>;
}

export interface SyncLockPort {
  runExclusive<T>(name: string, task: () => Promise<T>): Promise<T>;
}

const browserSyncLock: SyncLockPort = {
  async runExclusive<T>(name: string, task: () => Promise<T>): Promise<T> {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(name, { mode: 'exclusive' }, task);
    }
    // Older browsers retain same-instance protection; cross-tab locking is
    // enabled automatically where the Web Locks API is available.
    return task();
  }
};

export interface SyncResult {
  processed: number;
  acknowledged: number;
  failed: number;
  skipped: number;
  conflicts: number;
}

const permissions: Record<SyncEntity, Record<SyncOperation, SyncRole[]>> = {
  products: { create: ['owner', 'manager'], update: ['owner', 'manager'], delete: ['owner', 'manager'] },
  suppliers: { create: ['owner', 'manager'], update: ['owner', 'manager'], delete: [] },
  customers: { create: ['owner', 'manager', 'cashier'], update: ['owner', 'manager', 'cashier'], delete: ['owner', 'manager'] },
  sales: { create: ['owner', 'manager', 'cashier'], update: ['owner', 'manager'], delete: ['owner'] },
  expenses: { create: ['owner', 'manager'], update: ['owner', 'manager'], delete: ['owner'] },
  cashSessions: { create: ['owner', 'manager', 'cashier'], update: ['owner', 'manager', 'cashier'], delete: ['owner'] },
  stockMovements: { create: ['owner', 'manager', 'cashier'], update: [], delete: [] },
  settings: { create: ['owner'], update: ['owner'], delete: [] },
  supplierFinancialOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  purchaseOrderOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  purchaseReceiptOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  saleOperations: { create: ['owner', 'manager', 'cashier'], update: [], delete: [] },
  customerDebtOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  saleRefundOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  stockAdjustmentOperations: { create: ['owner', 'manager'], update: [], delete: [] },
  stocktakeOperations: { create: ['owner', 'manager'], update: [], delete: [] }
};

const validateActor = (actor: SyncActor, expectedStoreId: string): void => {
  if (!actor.uid || !actor.uid.trim()) throw new Error('Utilisateur non authentifié.');
  if (!actor.emailVerified) throw new Error('Adresse email non vérifiée : synchronisation refusée.');
  if (!actor.active) throw new Error('Adhésion à la boutique inactive.');
  if (!actor.storeId || actor.storeId !== expectedStoreId) {
    throw new Error('La boutique active ne correspond pas à la boutique de la tâche.');
  }
};

const validatePermission = (mutation: PendingSyncMutation, actor: SyncActor): void => {
  if (!permissions[mutation.entity][mutation.operation].includes(actor.role)) {
    throw new Error(`Le rôle ${actor.role} ne peut pas effectuer ${mutation.operation} sur ${mutation.entity}.`);
  }
  if ((mutation.operation === 'create' || mutation.operation === 'update') && !mutation.payload) {
    throw new Error('Le contenu de la mutation est manquant.');
  }
  if (mutation.entity === 'settings' && mutation.documentId !== 'main') {
    throw new Error('Les paramètres doivent cibler le document principal.');
  }
  if ((mutation.entity === 'stockMovements' || mutation.entity === 'purchaseOrderOperations' || mutation.entity === 'purchaseReceiptOperations' || mutation.entity === 'supplierFinancialOperations' || mutation.entity === 'saleOperations' || mutation.entity === 'customerDebtOperations' || mutation.entity === 'saleRefundOperations' || mutation.entity === 'stockAdjustmentOperations' || mutation.entity === 'stocktakeOperations') && mutation.operation !== 'create') {
    throw new Error('Les mouvements de stock sont des événements non modifiables.');
  }
};

export const createSyncCoordinator = (
  getActor: () => Promise<SyncActor | null>,
  adapter: SyncAdapter,
  outbox: SyncOutboxPort = syncOutbox,
  lock: SyncLockPort = browserSyncLock
) => {
  // Coalesce concurrent requests in this coordinator instance. This prevents
  // two UI triggers in the same tab from applying the same queued mutation twice.
  const inFlightByStore = new Map<string, Promise<SyncResult>>();

  const runSynchronization = async (storeId: string): Promise<SyncResult> => {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const actor = await getActor();
    if (!actor) throw new Error('Aucun utilisateur connecté.');
    validateActor(actor, storeId);

    const queued = await outbox.listPending(storeId);
    const now = Date.now();
    const pending = queued.filter(mutation => !mutation.blocked && (!mutation.nextAttemptAt || Date.parse(mutation.nextAttemptAt) <= now));
    const result: SyncResult = { processed: 0, acknowledged: 0, failed: 0, skipped: queued.length - pending.length, conflicts: 0 };

    for (const mutation of pending) {
      result.processed += 1;
      try {
        // Re-read identity before each write; account/store switches stop the batch.
        const currentActor = await getActor();
        if (!currentActor) throw new Error('Session expirée pendant la synchronisation.');
        validateActor(currentActor, storeId);
        if (mutation.storeId !== storeId) throw new Error('Tâche étrangère à la boutique active.');
        validatePermission(mutation, currentActor);
        await adapter.apply(mutation, currentActor);
        await outbox.acknowledge(storeId, mutation.id);
        result.acknowledged += 1;
      } catch (error) {
        if (error instanceof Error && /Conflit de|Révision .*invalide|Révision attendue/.test(error.message)) {
          await outbox.recordConflict(storeId, mutation.id, error);
          result.conflicts += 1;
        } else {
          await outbox.recordFailure(storeId, mutation.id, error);
        }
        result.failed += 1;
        if (error instanceof Error && /boutique active|Utilisateur non authentifié|Session expirée|Adresse email|Adhésion/.test(error.message)) {
          result.skipped += pending.length - result.processed;
          break;
        }
      }
    }
    return result;
  };

  return {
    synchronize(storeId: string): Promise<SyncResult> {
      const existing = inFlightByStore.get(storeId);
      if (existing) return existing;

      const operation = lock.runExclusive(`boutiquepro:sync:${storeId}`, () => runSynchronization(storeId));
      inFlightByStore.set(storeId, operation);
      void operation.finally(() => {
        if (inFlightByStore.get(storeId) === operation) inFlightByStore.delete(storeId);
      }).catch(() => {
        // The original promise remains responsible for surfacing failures.
      });
      return operation;
    }
  };
};
