import type { StoreCollection } from './storeDataService';

export type SyncEntity = StoreCollection | 'stockMovements' | 'settings' | 'supplierFinancialOperations' | 'purchaseOrderOperations' | 'purchaseReceiptOperations' | 'saleOperations' | 'customerDebtOperations' | 'saleRefundOperations' | 'stockAdjustmentOperations' | 'stocktakeOperations';
export type SyncOperation = 'create' | 'update' | 'delete';

export interface PendingSyncMutation {
  id: string;
  storeId: string;
  entity: SyncEntity;
  operation: SyncOperation;
  documentId: string;
  payload?: Record<string, unknown>;
  /** Exact pre-edit snapshot used later for safe three-way conflict resolution. */
  basePayload?: Record<string, unknown>;
  /** Required for version-checked updates; legacy remote documents start at revision 0. */
  expectedRevision?: number;
  createdAt: string;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: string;
  /** Permanent concurrency/validation conflict; requires an explicit user resolution. */
  blocked?: boolean;
}

const DATABASE_NAME = 'boutiquepro-sync';
const DATABASE_VERSION = 3;
const SALE_JOURNAL_STORE = 'saleJournal';
const SALE_REFUND_JOURNAL_STORE = 'saleRefundJournal';
const STORE_NAME = 'outbox';
const RETRY_BASE_DELAY_MS = 2_000;
const RETRY_MAX_DELAY_MS = 15 * 60 * 1_000;

export const getSyncRetryDelayMs = (attempt: number): number => {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error('Numéro de tentative invalide.');
  return Math.min(RETRY_BASE_DELAY_MS * (2 ** Math.min(attempt - 1, 20)), RETRY_MAX_DELAY_MS);
};

let databasePromise: Promise<IDBDatabase> | undefined;

const openDatabase = (): Promise<IDBDatabase> => {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Le stockage local sécurisé (IndexedDB) est indisponible sur cet appareil.'));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by-store-created', ['storeId', 'createdAt'], { unique: false });
      }
      if (!database.objectStoreNames.contains(SALE_JOURNAL_STORE)) {
        const journal = database.createObjectStore(SALE_JOURNAL_STORE, { keyPath: 'syncId' });
        journal.createIndex('by-store-created', ['storeId', 'createdAt'], { unique: false });
      }
      if (!database.objectStoreNames.contains(SALE_REFUND_JOURNAL_STORE)) {
        const journal = database.createObjectStore(SALE_REFUND_JOURNAL_STORE, { keyPath: 'refundId' });
        journal.createIndex('by-store-created', ['storeId', 'createdAt'], { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error ?? new Error('Impossible d’ouvrir la file de synchronisation.'));
    };
    request.onblocked = () => {
      databasePromise = undefined;
      reject(new Error('La mise à jour du stockage est bloquée par un autre onglet ouvert.'));
    };
  });
  return databasePromise;
};

const validateMutation = (mutation: PendingSyncMutation): void => {
  if (!mutation.id.trim() || mutation.id !== mutation.id.trim() || mutation.id.includes('/')) {
    throw new Error('Clé d’idempotence invalide.');
  }
  if (!mutation.storeId.trim() || mutation.storeId.includes('/')) {
    throw new Error('Identifiant de boutique invalide.');
  }
  if (!mutation.documentId.trim() || mutation.documentId.includes('/')) {
    throw new Error('Identifiant de document invalide.');
  }
  if (!Number.isInteger(mutation.attempts) || mutation.attempts < 0) {
    throw new Error('Nombre de tentatives invalide.');
  }
  if (!['create', 'update', 'delete'].includes(mutation.operation)) {
    throw new Error('Opération de synchronisation invalide.');
  }
  if (!['products', 'customers', 'suppliers', 'sales', 'expenses', 'cashSessions', 'stockMovements', 'settings', 'supplierFinancialOperations', 'purchaseOrderOperations', 'purchaseReceiptOperations', 'saleOperations', 'customerDebtOperations', 'saleRefundOperations', 'stockAdjustmentOperations', 'stocktakeOperations'].includes(mutation.entity)) {
    throw new Error('Type de donnée à synchroniser invalide.');
  }
  if ((mutation.entity === 'stockMovements' && mutation.operation !== 'create')
    || (mutation.entity === 'supplierFinancialOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'purchaseOrderOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'saleOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'customerDebtOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'saleRefundOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'stockAdjustmentOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'stocktakeOperations' && mutation.operation !== 'create')
    || (mutation.entity === 'settings' && mutation.operation === 'delete')) {
    throw new Error('Cette opération est interdite pour ce type de donnée.');
  }
  if (Number.isNaN(Date.parse(mutation.createdAt))) {
    throw new Error('Date de création de la tâche invalide.');
  }
  if (mutation.operation === 'update'
    && (!Number.isInteger(mutation.expectedRevision) || (mutation.expectedRevision as number) < 0)) {
    throw new Error('Révision attendue invalide pour cette modification.');
  }
  if (mutation.operation !== 'update' && mutation.expectedRevision !== undefined) {
    throw new Error('Une révision attendue ne s’applique qu’aux modifications.');
  }
  if (mutation.nextAttemptAt !== undefined && !Number.isFinite(Date.parse(mutation.nextAttemptAt))) {
    throw new Error('Date de nouvelle tentative invalide.');
  }
  if (mutation.payload !== undefined
    && (mutation.payload === null || typeof mutation.payload !== 'object' || Array.isArray(mutation.payload))) {
    throw new Error('Contenu de synchronisation invalide.');
  }
  if (mutation.basePayload !== undefined
    && (mutation.basePayload === null || typeof mutation.basePayload !== 'object' || Array.isArray(mutation.basePayload))) {
    throw new Error('État de référence de synchronisation invalide.');
  }
  if (mutation.basePayload !== undefined && mutation.operation !== 'update' && mutation.operation !== 'delete') {
    throw new Error('Un état de référence ne s’applique qu’aux modifications et suppressions sécurisées.');
  }
  if (mutation.operation === 'delete' && !mutation.basePayload) {
    throw new Error('Une suppression doit contenir l’état de référence du document.');
  }
  if (mutation.basePayload && mutation.basePayload.id !== mutation.documentId) {
    throw new Error('L’état de référence ne correspond pas au document ciblé.');
  }

  // A queued payload must never silently target another document.
  // Sales keep a human-readable receipt id and use syncId as their storage key.
  if (mutation.payload && typeof mutation.payload.id === 'string') {
    const payloadDocumentId = mutation.entity === 'sales'
      && typeof mutation.payload.syncId === 'string'
      ? mutation.payload.syncId
      : mutation.payload.id;
    if (payloadDocumentId !== mutation.documentId) {
      throw new Error('Le document ciblé ne correspond pas à son identifiant dans le contenu.');
    }
  }
  if (mutation.entity === 'stocktakeOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || !Array.isArray(mutation.payload.lines) || mutation.payload.lines.length === 0
      || !Array.isArray(mutation.payload.stockMovements) || mutation.payload.createdBy === undefined)) {
    throw new Error('Inventaire physique invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'stockAdjustmentOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || typeof mutation.payload.productId !== 'string' || !mutation.payload.productBefore
      || !mutation.payload.productAfter || !mutation.payload.movement
      || mutation.payload.createdBy === undefined)) {
    throw new Error('Ajustement de stock invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'saleRefundOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || typeof mutation.payload.saleId !== 'string' || !mutation.payload.saleBefore
      || !mutation.payload.saleAfter || !Array.isArray(mutation.payload.stockMovements)
      || mutation.payload.stockMovements.length === 0
      || mutation.payload.createdBy === undefined)) {
    throw new Error('Opération de remboursement invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'customerDebtOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || mutation.payload.customerId === undefined || !mutation.payload.customerBefore
      || !mutation.payload.customerAfter || !mutation.payload.transaction
      || mutation.payload.createdBy === undefined)) {
    throw new Error('Opération de règlement client invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'saleOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || !mutation.payload.sale || !Array.isArray(mutation.payload.stockMovements)
      || (mutation.payload.sale as Record<string, unknown>).syncId !== mutation.documentId
      || mutation.payload.createdBy === undefined)) {
    throw new Error('Opération de vente invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'purchaseOrderOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || !mutation.payload.order || typeof mutation.payload.order !== 'object')) {
    throw new Error('Commande fournisseur invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'purchaseReceiptOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || mutation.payload.idempotencyKey !== mutation.documentId
      || !mutation.payload.receipt || !mutation.payload.order
      || !Array.isArray(mutation.payload.products) || !mutation.payload.ledgerEntry)) {
    throw new Error('Réception fournisseur invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'supplierFinancialOperations'
    && (!mutation.payload || mutation.payload.id !== mutation.documentId
      || !['payment', 'refund'].includes(String(mutation.payload.operation)))) {
    throw new Error('Opération financière fournisseur invalide dans la file de synchronisation.');
  }
  if (mutation.entity === 'settings' && mutation.documentId !== 'main') {
    throw new Error('Les paramètres de boutique doivent cibler le document principal.');
  }
};

/**
 * Durable local outbox. It records intent only; it never contacts Firebase.
 * The caller must use the mutation id as an idempotency key when applying it.
 */
const hasSameIntent = (previous: PendingSyncMutation, mutation: PendingSyncMutation): boolean =>
  previous.storeId === mutation.storeId
  && previous.entity === mutation.entity
  && previous.operation === mutation.operation
  && previous.documentId === mutation.documentId
  && previous.expectedRevision === mutation.expectedRevision
  && JSON.stringify(previous.basePayload ?? null) === JSON.stringify(mutation.basePayload ?? null)
  && JSON.stringify(previous.payload ?? null) === JSON.stringify(mutation.payload ?? null);

const persistBatch = async (mutations: PendingSyncMutation[]): Promise<void> => {
  if (mutations.length === 0) return;
  mutations.forEach(validateMutation);
  const ids = new Set<string>();
  for (const mutation of mutations) {
    if (ids.has(mutation.id)) throw new Error('La file contient plusieurs opérations avec la même clé d’idempotence.');
    ids.add(mutation.id);
  }
  const storeId = mutations[0].storeId;
  if (mutations.some(mutation => mutation.storeId !== storeId)) {
    throw new Error('Un lot de synchronisation ne peut concerner qu’une seule boutique.');
  }

  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    let collision = false;
    for (const mutation of mutations) {
      const existing = store.get(mutation.id);
      existing.onsuccess = () => {
        const previous = existing.result as PendingSyncMutation | undefined;
        if (!previous) {
          store.add(mutation);
        } else if (!hasSameIntent(previous, mutation)) {
          collision = true;
          transaction.abort();
        }
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(collision
      ? new Error('Une clé d’idempotence du lot est déjà utilisée pour une autre opération.')
      : transaction.error ?? new Error('Échec de mise en file.'));
    transaction.onabort = () => reject(collision
      ? new Error('Une clé d’idempotence du lot est déjà utilisée pour une autre opération.')
      : transaction.error ?? new Error('Mise en file annulée.'));
  });
};

/**
 * Durable local outbox. It records intent only; it never contacts Firebase.
 * The caller must use the mutation id as an idempotency key when applying it.
 */

export interface SaleCommitJournalRecord {
  syncId: string;
  storeId: string;
  createdAt: string;
  sale: Record<string, unknown>;
  products: unknown[];
  customers: unknown[];
  sales: unknown[];
}

const validateSaleJournalRecord = (record: SaleCommitJournalRecord): void => {
  if (!record.syncId.trim() || record.syncId.includes('/')) throw new Error('Identifiant de vente invalide dans le journal.');
  if (!record.storeId.trim() || record.storeId.includes('/')) throw new Error('Identifiant de boutique invalide dans le journal.');
  if (!Number.isFinite(Date.parse(record.createdAt))) throw new Error('Date invalide dans le journal de vente.');
  if (!record.sale || record.sale.syncId !== record.syncId) throw new Error('La vente du journal ne correspond pas à son identifiant.');
  if (!Array.isArray(record.products) || !Array.isArray(record.customers) || !Array.isArray(record.sales)) {
    throw new Error('Instantané local incomplet dans le journal de vente.');
  }
};

const persistSaleCommit = async (
  mutations: PendingSyncMutation[],
  record: SaleCommitJournalRecord
): Promise<void> => {
  validateSaleJournalRecord(record);
  if (mutations.length === 0 || mutations.some(item => item.storeId !== record.storeId)) {
    throw new Error('Le journal et les mutations doivent appartenir à la même boutique.');
  }
  mutations.forEach(validateMutation);
  const ids = new Set<string>();
  for (const item of mutations) {
    if (ids.has(item.id)) throw new Error('Clé d’idempotence dupliquée dans le lot.');
    ids.add(item.id);
  }
  if (!mutations.some(item => (item.entity === 'sales' || item.entity === 'saleOperations') && item.documentId === record.syncId)) {
    throw new Error('Le lot ne contient pas la vente du journal.');
  }

  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([STORE_NAME, SALE_JOURNAL_STORE], 'readwrite');
    const outbox = transaction.objectStore(STORE_NAME);
    const journal = transaction.objectStore(SALE_JOURNAL_STORE);
    let collision = false;
    let journalCollision = false;

    const existingJournal = journal.get(record.syncId);
    existingJournal.onsuccess = () => {
      const previous = existingJournal.result as SaleCommitJournalRecord | undefined;
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
        journalCollision = true;
        transaction.abort();
        return;
      }
      if (!previous) journal.add(record);
    };
    existingJournal.onerror = () => transaction.abort();

    for (const mutation of mutations) {
      const existing = outbox.get(mutation.id);
      existing.onsuccess = () => {
        const previous = existing.result as PendingSyncMutation | undefined;
        if (!previous) outbox.add(mutation);
        else if (!hasSameIntent(previous, mutation)) {
          collision = true;
          transaction.abort();
        }
      };
      existing.onerror = () => transaction.abort();
    }

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(journalCollision
      ? new Error('Cette vente possède déjà un journal différent.')
      : collision
        ? new Error('Une clé d’idempotence du lot est déjà utilisée pour une autre opération.')
        : transaction.error ?? new Error('Échec de validation durable de la vente.'));
    transaction.onabort = () => reject(journalCollision
      ? new Error('Cette vente possède déjà un journal différent.')
      : collision
        ? new Error('Une clé d’idempotence du lot est déjà utilisée pour une autre opération.')
        : transaction.error ?? new Error('Validation durable de la vente annulée.'));
  });
};

export interface SaleRefundJournalRecord {
  refundId: string;
  saleId: string;
  storeId: string;
  createdAt: string;
  products: unknown[];
  customers: unknown[];
  sales: unknown[];
}

const persistSaleRefund = async (
  mutation: PendingSyncMutation,
  record: SaleRefundJournalRecord
): Promise<void> => {
  validateMutation(mutation);
  if (mutation.entity !== 'saleRefundOperations' || mutation.operation !== 'create'
    || mutation.documentId !== record.refundId || mutation.storeId !== record.storeId
    || mutation.payload?.saleId !== record.saleId
    || !record.refundId.trim() || record.refundId.includes('/')
    || !record.saleId.trim() || record.saleId.includes('/')
    || !record.storeId.trim() || record.storeId.includes('/')
    || !Number.isFinite(Date.parse(record.createdAt))
    || !Array.isArray(record.products) || !Array.isArray(record.customers) || !Array.isArray(record.sales)) {
    throw new Error('Journal de remboursement invalide ou incomplet.');
  }
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([STORE_NAME, SALE_REFUND_JOURNAL_STORE], 'readwrite');
    const outbox = transaction.objectStore(STORE_NAME);
    const journal = transaction.objectStore(SALE_REFUND_JOURNAL_STORE);
    let collision = false;
    let journalCollision = false;
    const existingJournal = journal.get(record.refundId);
    existingJournal.onsuccess = () => {
      const previous = existingJournal.result as SaleRefundJournalRecord | undefined;
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) {
        journalCollision = true;
        transaction.abort();
      } else if (!previous) journal.add(record);
    };
    existingJournal.onerror = () => transaction.abort();
    const existing = outbox.get(mutation.id);
    existing.onsuccess = () => {
      const previous = existing.result as PendingSyncMutation | undefined;
      if (!previous) outbox.add(mutation);
      else if (!hasSameIntent(previous, mutation)) {
        collision = true;
        transaction.abort();
      }
    };
    existing.onerror = () => transaction.abort();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(journalCollision
      ? new Error('Ce remboursement possède déjà un journal différent.')
      : collision ? new Error('La clé d’idempotence du remboursement est déjà utilisée.')
      : transaction.error ?? new Error('Échec de sauvegarde durable du remboursement.'));
    transaction.onabort = () => reject(journalCollision
      ? new Error('Ce remboursement possède déjà un journal différent.')
      : collision ? new Error('La clé d’idempotence du remboursement est déjà utilisée.')
      : transaction.error ?? new Error('Sauvegarde durable du remboursement annulée.'));
  });
};

export const syncOutbox = {
  async enqueue(mutation: PendingSyncMutation): Promise<void> {
    await persistBatch([mutation]);
  },

  /** Persists every intent in one IndexedDB transaction or persists none. */
  async enqueueBatch(mutations: PendingSyncMutation[]): Promise<void> {
    await persistBatch(mutations);
  },
  /** Commits the recovery snapshot and its remote intents in one IndexedDB transaction. */
  async commitSale(mutations: PendingSyncMutation[], record: SaleCommitJournalRecord): Promise<void> {
    await persistSaleCommit(mutations, record);
  },
  async listPendingSaleCommits(storeId: string): Promise<SaleCommitJournalRecord[]> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(SALE_JOURNAL_STORE, 'readonly');
      const range = IDBKeyRange.bound([storeId, ''], [storeId, '\uffff']);
      const request = transaction.objectStore(SALE_JOURNAL_STORE).index('by-store-created').getAll(range);
      request.onsuccess = () => resolve(request.result as SaleCommitJournalRecord[]);
      request.onerror = () => reject(request.error ?? new Error('Lecture du journal de vente impossible.'));
    });
  },
  async completeSaleCommit(storeId: string, syncId: string): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SALE_JOURNAL_STORE, 'readwrite');
      const store = transaction.objectStore(SALE_JOURNAL_STORE);
      const request = store.get(syncId);
      request.onsuccess = () => {
        const record = request.result as SaleCommitJournalRecord | undefined;
        if (record && record.storeId === storeId) store.delete(syncId);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible de clôturer le journal de vente.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Clôture du journal de vente annulée.'));
    });
  },
  /** Atomically persist a refund snapshot and its immutable remote intent. */
  async commitSaleRefund(mutation: PendingSyncMutation, record: SaleRefundJournalRecord): Promise<void> {
    await persistSaleRefund(mutation, record);
  },
  async listPendingSaleRefunds(storeId: string): Promise<SaleRefundJournalRecord[]> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(SALE_REFUND_JOURNAL_STORE, 'readonly');
      const range = IDBKeyRange.bound([storeId, ''], [storeId, '\uffff']);
      const request = transaction.objectStore(SALE_REFUND_JOURNAL_STORE).index('by-store-created').getAll(range);
      request.onsuccess = () => resolve(request.result as SaleRefundJournalRecord[]);
      request.onerror = () => reject(request.error ?? new Error('Lecture du journal de remboursement impossible.'));
    });
  },
  async completeSaleRefund(storeId: string, refundId: string): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SALE_REFUND_JOURNAL_STORE, 'readwrite');
      const store = transaction.objectStore(SALE_REFUND_JOURNAL_STORE);
      const request = store.get(refundId);
      request.onsuccess = () => {
        const record = request.result as SaleRefundJournalRecord | undefined;
        if (record && record.storeId === storeId) store.delete(refundId);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible de clôturer le journal de remboursement.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Clôture du journal de remboursement annulée.'));
    });
  },
  async listPending(storeId: string): Promise<PendingSyncMutation[]> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const range = IDBKeyRange.bound([storeId, ''], [storeId, '\uffff']);
      const request = transaction.objectStore(STORE_NAME).index('by-store-created').getAll(range);
      request.onsuccess = () => {
        const items = (request.result as PendingSyncMutation[])
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
        resolve(items);
      };
      request.onerror = () => reject(request.error ?? new Error('Lecture de la file impossible.'));
    });
  },

  /** Returns only blocked mutations belonging to the requested boutique. */
  async listBlocked(storeId: string): Promise<PendingSyncMutation[]> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const pending = await this.listPending(storeId);
    return pending.filter(item => item.blocked === true);
  },

  /**
   * Explicitly discards a blocked local intent. This never changes remote data;
   * callers must obtain a deliberate user decision before invoking it.
   */
  async discardConflict(storeId: string, id: string): Promise<boolean> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      let discarded = false;
      request.onsuccess = () => {
        const item = request.result as PendingSyncMutation | undefined;
        if (item && item.storeId === storeId && item.blocked === true) {
          store.delete(id);
          discarded = true;
        }
      };
      transaction.oncomplete = () => resolve(discarded);
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible de clôturer le conflit.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Clôture du conflit annulée.'));
    });
  },

  /**
   * Atomically replaces one blocked local intent with a freshly reviewed intent.
   * The old conflict is retained unless the replacement can be inserted in the
   * same IndexedDB transaction. This method never contacts the remote service.
   */
  async replaceConflict(
    storeId: string,
    blockedId: string,
    replacement: PendingSyncMutation
  ): Promise<void> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    validateMutation(replacement);
    if (replacement.storeId !== storeId || replacement.id === blockedId || replacement.blocked) {
      throw new Error('La nouvelle opération ne correspond pas au remplacement demandé.');
    }
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const previousRequest = store.get(blockedId);
      const replacementRequest = store.get(replacement.id);
      let invalid = false;
      let reason = 'Le conflit local n’est plus disponible pour remplacement.';
      let checked = 0;
      const finishCheck = () => {
        checked += 1;
        if (checked !== 2 || invalid) return;
        const previous = previousRequest.result as PendingSyncMutation | undefined;
        const existingReplacement = replacementRequest.result as PendingSyncMutation | undefined;
        if (!previous || previous.storeId !== storeId || previous.blocked !== true) {
          invalid = true;
          reason = 'Le conflit local n’est plus disponible pour remplacement.';
          transaction.abort();
          return;
        }
        if (existingReplacement) {
          invalid = true;
          reason = 'La nouvelle clé d’idempotence existe déjà dans la file.';
          transaction.abort();
          return;
        }
        store.add(replacement);
        store.delete(blockedId);
      };
      previousRequest.onsuccess = finishCheck;
      replacementRequest.onsuccess = finishCheck;
      previousRequest.onerror = () => transaction.abort();
      replacementRequest.onerror = () => transaction.abort();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(invalid
        ? new Error(reason)
        : transaction.error ?? new Error('Remplacement atomique du conflit impossible.'));
      transaction.onabort = () => reject(invalid
        ? new Error(reason)
        : transaction.error ?? new Error('Remplacement atomique du conflit annulé.'));
    });
  },

  async recordConflict(storeId: string, id: string, error: unknown): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      request.onsuccess = () => {
        const item = request.result as PendingSyncMutation | undefined;
        if (!item || item.storeId !== storeId) return;
        store.put({
          ...item,
          attempts: item.attempts + 1,
          lastError: error instanceof Error ? error.message : String(error),
          blocked: true,
          nextAttemptAt: undefined
        });
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible de bloquer la mutation en conflit.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Blocage de la mutation annulé.'));
    });
  },
  async recordFailure(storeId: string, id: string, error: unknown): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      request.onsuccess = () => {
        const item = request.result as PendingSyncMutation | undefined;
        if (item && item.storeId === storeId) {
          item.attempts += 1;
          item.lastError = error instanceof Error ? error.message : String(error);
          item.nextAttemptAt = new Date(Date.now() + getSyncRetryDelayMs(item.attempts)).toISOString();
          store.put(item);
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible d’enregistrer l’échec.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Enregistrement de l’échec annulé.'));
    });
  },

  async acknowledge(storeId: string, id: string): Promise<void> {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(id);
      request.onsuccess = () => {
        const item = request.result as PendingSyncMutation | undefined;
        if (item && item.storeId === storeId) store.delete(id);
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Impossible de confirmer la synchronisation.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Confirmation de synchronisation annulée.'));
    });
  }
};
