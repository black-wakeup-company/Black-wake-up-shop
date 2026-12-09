export type SupplierFinancialOperation = 'payment' | 'refund';

export interface SupplierFinancialJournalRecord {
  idempotencyKey: string;
  storeId: string;
  operation: SupplierFinancialOperation;
  createdAt: string;
  transaction: Record<string, unknown>;
  ledgerEntries: Record<string, unknown>[];
}

const DATABASE_NAME = 'boutiquepro-supplier-financial-recovery';
const DATABASE_VERSION = 1;
const STORE_NAME = 'pending';

const validateRecord = (record: SupplierFinancialJournalRecord): void => {
  if (!record.idempotencyKey || record.idempotencyKey !== record.idempotencyKey.trim() || record.idempotencyKey.includes('/')) {
    throw new Error('Clé de récupération fournisseur invalide.');
  }
  if (!record.storeId || record.storeId !== record.storeId.trim() || record.storeId.includes('/')) {
    throw new Error('Boutique de récupération fournisseur invalide.');
  }
  if (record.operation !== 'payment' && record.operation !== 'refund') {
    throw new Error('Type d’opération financière fournisseur invalide.');
  }
  if (!Number.isFinite(Date.parse(record.createdAt))) {
    throw new Error('Date de récupération fournisseur invalide.');
  }
  const transactionId = record.transaction?.id;
  if (typeof transactionId !== 'string' || transactionId !== record.idempotencyKey) {
    throw new Error('Identifiant de transaction incohérent dans le journal fournisseur.');
  }
  if (!Array.isArray(record.ledgerEntries) || record.ledgerEntries.length === 0
    || record.ledgerEntries.some(entry => typeof entry?.id !== 'string' || !entry.id.trim())) {
    throw new Error('Écritures du journal fournisseur absentes ou invalides.');
  }
  if (record.ledgerEntries.some(entry => entry.sourceId !== record.idempotencyKey)) {
    throw new Error('Les écritures ne correspondent pas à la transaction fournisseur.');
  }
};

const openDatabase = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  if (typeof indexedDB === 'undefined') {
    reject(new Error('Le stockage de récupération fournisseur est indisponible.'));
    return;
  }
  const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains(STORE_NAME)) {
      database.createObjectStore(STORE_NAME, { keyPath: 'idempotencyKey' });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('Ouverture du journal fournisseur impossible.'));
});

export const supplierFinancialJournal = {
  async commit(record: SupplierFinancialJournalRecord): Promise<void> {
    validateRecord(record);
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(record.idempotencyKey);
      let collision = false;
      request.onsuccess = () => {
        const existing = request.result as SupplierFinancialJournalRecord | undefined;
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(record)) collision = true;
          return;
        }
        store.add(record);
      };
      transaction.oncomplete = () => {
        database.close();
        if (collision) reject(new Error('Cette clé de récupération correspond déjà à une autre opération fournisseur.'));
        else resolve();
      };
      transaction.onerror = () => {
        database.close();
        reject(transaction.error || new Error('Écriture du journal fournisseur impossible.'));
      };
      transaction.onabort = () => {
        database.close();
        reject(transaction.error || new Error('Écriture du journal fournisseur interrompue.'));
      };
    });
  },

  async listPending(storeId: string): Promise<SupplierFinancialJournalRecord[]> {
    if (!storeId || storeId !== storeId.trim() || storeId.includes('/')) {
      throw new Error('Boutique de récupération fournisseur invalide.');
    }
    const database = await openDatabase();
    const records = await new Promise<SupplierFinancialJournalRecord[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const request = transaction.objectStore(STORE_NAME).getAll();
      request.onsuccess = () => resolve((request.result as SupplierFinancialJournalRecord[])
        .filter(record => record.storeId === storeId)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt)));
      request.onerror = () => reject(request.error || new Error('Lecture du journal fournisseur impossible.'));
    }).finally(() => database.close());
    return records;
  },

  async complete(storeId: string, idempotencyKey: string): Promise<boolean> {
    if (!storeId || !idempotencyKey) return false;
    const database = await openDatabase();
    return new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(idempotencyKey);
      let removed = false;
      request.onsuccess = () => {
        const record = request.result as SupplierFinancialJournalRecord | undefined;
        if (record?.storeId === storeId) {
          store.delete(idempotencyKey);
          removed = true;
        }
      };
      transaction.oncomplete = () => { database.close(); resolve(removed); };
      transaction.onerror = () => { database.close(); reject(transaction.error || new Error('Clôture du journal fournisseur impossible.')); };
      transaction.onabort = () => { database.close(); reject(transaction.error || new Error('Clôture du journal fournisseur interrompue.')); };
    });
  }
};
