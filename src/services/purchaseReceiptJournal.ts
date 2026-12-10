export interface PurchaseReceiptCommitJournalRecord {
  idempotencyKey: string;
  storeId: string;
  createdAt: string;
  receipt: Record<string, unknown>;
  order: Record<string, unknown>;
  products: unknown[];
  productsBefore: unknown[];
  ledgerEntry: Record<string, unknown>;
}

const DATABASE_NAME = 'boutiquepro-purchase-recovery';
const DATABASE_VERSION = 1;
const STORE_NAME = 'purchaseJournal';

let databasePromise: Promise<IDBDatabase> | undefined;

const validateRecord = (record: PurchaseReceiptCommitJournalRecord): void => {
  for (const [label, value] of [['Clé d’idempotence', record.idempotencyKey], ['Boutique', record.storeId]] as const) {
    if (!value.trim() || value !== value.trim() || value.includes('/')) {
      throw new Error(`${label} invalide dans le journal de réception.`);
    }
  }
  if (!Number.isFinite(Date.parse(record.createdAt))) {
    throw new Error('Date invalide dans le journal de réception.');
  }
  if (!record.receipt || record.receipt.idempotencyKey !== record.idempotencyKey) {
    throw new Error('La réception ne correspond pas à sa clé d’idempotence.');
  }
  if (!record.order || typeof record.order.id !== 'string' || !record.order.id.trim()) {
    throw new Error('Commande invalide dans le journal de réception.');
  }
  if (!record.ledgerEntry || typeof record.ledgerEntry.id !== 'string'
    || record.ledgerEntry.sourceId !== record.receipt.id) {
    throw new Error('Écriture fournisseur incohérente dans le journal.');
  }
  if (!Array.isArray(record.products) || record.products.length === 0) {
    throw new Error('Instantané des produits absent du journal de réception.');
  }
  if (!Array.isArray(record.productsBefore) || record.productsBefore.length === 0) {
    throw new Error('Instantané initial des produits absent du journal de réception.');
  }
};

const openDatabase = (): Promise<IDBDatabase> => {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB est indisponible sur cet appareil.'));
  }
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'idempotencyKey' });
        store.createIndex('by-store-created', ['storeId', 'createdAt'], { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error ?? new Error('Ouverture du journal de réception impossible.'));
    };
    request.onblocked = () => {
      databasePromise = undefined;
      reject(new Error('Le journal de réception est verrouillé par un autre onglet.'));
    };
  });
  return databasePromise;
};

export const purchaseReceiptJournal = {
  /** Persists a complete recovery snapshot. Replaying the same intent is safe. */
  async commit(record: PurchaseReceiptCommitJournalRecord): Promise<void> {
    validateRecord(record);
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(record.idempotencyKey);
      let collision = false;
      request.onsuccess = () => {
        const previous = request.result as PurchaseReceiptCommitJournalRecord | undefined;
        if (!previous) store.add(record);
        else if (JSON.stringify(previous) !== JSON.stringify(record)) {
          collision = true;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(collision
        ? new Error('Cette clé d’idempotence possède déjà une réception différente.')
        : transaction.error ?? new Error('Écriture du journal de réception impossible.'));
      transaction.onabort = () => reject(collision
        ? new Error('Cette clé d’idempotence possède déjà une réception différente.')
        : transaction.error ?? new Error('Écriture du journal de réception annulée.'));
    });
  },

  async listPending(storeId: string): Promise<PurchaseReceiptCommitJournalRecord[]> {
    if (!storeId.trim() || storeId.includes('/')) throw new Error('Identifiant de boutique invalide.');
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const range = IDBKeyRange.bound([storeId, ''], [storeId, '\\uffff']);
      const request = transaction.objectStore(STORE_NAME).index('by-store-created').getAll(range);
      request.onsuccess = () => resolve((request.result as PurchaseReceiptCommitJournalRecord[])
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
      request.onerror = () => reject(request.error ?? new Error('Lecture du journal de réception impossible.'));
    });
  },

  /** Removes a recovery record only after the caller has durably applied it. */
  async complete(storeId: string, idempotencyKey: string): Promise<boolean> {
    const database = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(idempotencyKey);
      let removed = false;
      request.onsuccess = () => {
        const record = request.result as PurchaseReceiptCommitJournalRecord | undefined;
        if (record && record.storeId === storeId) {
          store.delete(idempotencyKey);
          removed = true;
        }
      };
      transaction.oncomplete = () => resolve(removed);
      transaction.onerror = () => reject(transaction.error ?? new Error('Clôture du journal de réception impossible.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Clôture du journal de réception annulée.'));
    });
  }
};
