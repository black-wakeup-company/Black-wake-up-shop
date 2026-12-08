import type { StoreCollection } from './storeDataService';

export type SyncEntity = StoreCollection | 'stockMovements' | 'settings';
export type SyncOperation = 'create' | 'update' | 'delete';

export interface PendingSyncMutation {
  id: string;
  storeId: string;
  entity: SyncEntity;
  operation: SyncOperation;
  documentId: string;
  payload?: Record<string, unknown>;
  createdAt: string;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: string;
}

const DATABASE_NAME = 'boutiquepro-sync';
const DATABASE_VERSION = 1;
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
  if (!['products', 'customers', 'sales', 'expenses', 'cashSessions', 'stockMovements', 'settings'].includes(mutation.entity)) {
    throw new Error('Type de donnée à synchroniser invalide.');
  }
  if ((mutation.entity === 'stockMovements' && mutation.operation !== 'create')
    || (mutation.entity === 'settings' && mutation.operation === 'delete')) {
    throw new Error('Cette opération est interdite pour ce type de donnée.');
  }
  if (Number.isNaN(Date.parse(mutation.createdAt))) {
    throw new Error('Date de création de la tâche invalide.');
  }
  if (mutation.nextAttemptAt !== undefined && !Number.isFinite(Date.parse(mutation.nextAttemptAt))) {
    throw new Error('Date de nouvelle tentative invalide.');
  }
  if (mutation.payload !== undefined
    && (mutation.payload === null || typeof mutation.payload !== 'object' || Array.isArray(mutation.payload))) {
    throw new Error('Contenu de synchronisation invalide.');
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
      const range = IDBKeyRange.bound([storeId, ''], [storeId, '\\uffff']);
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
};const persistSaleCommit = async (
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
  if (!mutations.some(item => item.entity === 'sales' && item.documentId === record.syncId)) {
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

/**
 * Durable local outbox. It records intent only; it never contacts Firebase.
 * The caller must use the mutation id as an idempotency key when applying it.
 */
const hasSameIntent = (previous: PendingSyncMutation, mutation: PendingSyncMutation): boolean =>
  previous.storeId === mutation.storeId
  && previous.entity === mutation.entity
  && previous.operation === mutation.operation
  && previous.documentId === mutation.documentId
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
export const syncOutbox = {
  async enqueue(mutation: PendingSyncMutation): Promise<void> {
    await persistBatch([mutation]);
  },

  /** Persists every intent in one IndexedDB transaction or persists none. */
  async enqueueBatch(mutations: PendingSyncMutation[]): Promise<void> {
    await persistBatch(mutations);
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
