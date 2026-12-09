import { doc, getFirestore, runTransaction, type Firestore } from 'firebase/firestore';
import { auth } from './firebase';
import type { PendingSyncMutation } from './syncOutbox';
import type { SyncActor, SyncAdapter } from './syncCoordinator';

const db = getFirestore(auth.app);

const collections = new Set([
  'products',
  'customers',
  'suppliers',
  'sales',
  'expenses',
  'cashSessions'
]);

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record).sort().reduce<Record<string, unknown>>(
      (result, key) => {
        result[key] = canonicalize(record[key]);
        return result;
      },
      {}
    );
  }
  return value;
};

const samePayload = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

const validatePayload = (
  mutation: PendingSyncMutation,
  actor: SyncActor
): Record<string, unknown> => {
  const payload = mutation.payload;
  if (!payload) throw new Error('Contenu manquant : création Firebase refusée.');

  if (mutation.entity === 'settings') {
    if (mutation.documentId !== 'main') {
      throw new Error('Les paramètres doivent cibler le document principal.');
    }
    return payload;
  }

  if (mutation.entity === 'purchaseOrderOperations') {
    const order = payload.order as Record<string, unknown> | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || typeof payload.createdAt !== 'string'
      || !Number.isFinite(Date.parse(payload.createdAt)) || !order || typeof order !== 'object'
      || Array.isArray(order) || order.id !== mutation.documentId
      || typeof order.supplierId !== 'string' || !order.supplierId.trim()
      || !['FC', 'USD'].includes(String(order.currency)) || order.status !== 'ordered'
      || !Array.isArray(order.items) || order.items.length === 0) {
      throw new Error('Contenu de synchronisation de commande fournisseur invalide.');
    }
    return payload;
  }

  if (mutation.entity === 'purchaseReceiptOperations') {
    const receipt = payload.receipt as Record<string, unknown> | undefined;
    const order = payload.order as Record<string, unknown> | undefined;
    const ledger = payload.ledgerEntry as Record<string, unknown> | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.idempotencyKey !== mutation.documentId || payload.createdBy !== actor.uid
      || typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt))
      || !receipt || receipt.idempotencyKey !== mutation.documentId
      || !order || typeof order.id !== 'string' || receipt.purchaseOrderId !== order.id
      || !Array.isArray(payload.products) || payload.products.length === 0
      || !ledger || ledger.sourceId !== receipt.id || ledger.supplierId !== receipt.supplierId) {
      throw new Error('Contenu de synchronisation de réception fournisseur invalide.');
    }
    return payload;
  }

  if (mutation.entity === 'supplierFinancialOperations') {
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || !['payment', 'refund'].includes(String(payload.operation))
      || typeof payload.supplierId !== 'string' || !payload.supplierId.trim()
      || typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt))
      || payload.createdBy !== actor.uid
      || !payload.transaction || typeof payload.transaction !== 'object'
      || Array.isArray(payload.transaction)
      || !Array.isArray(payload.ledgerEntries) || payload.ledgerEntries.length === 0) {
      throw new Error('Contenu de synchronisation financière fournisseur invalide.');
    }
    const transaction = payload.transaction as Record<string, unknown>;
    const expectedActorField = payload.operation === 'payment' ? transaction.createdBy : transaction.receivedBy;
    if (transaction.id !== mutation.documentId || transaction.supplierId !== payload.supplierId
      || typeof expectedActorField !== 'string' || !expectedActorField.trim()) {
      throw new Error('Identité de la transaction fournisseur incohérente.');
    }
    const seen = new Set<string>();
    for (const rawEntry of payload.ledgerEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new Error('Écriture comptable fournisseur invalide.');
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.includes('/')
        || seen.has(entry.id) || entry.supplierId !== payload.supplierId
        || entry.sourceId !== mutation.documentId
        || typeof entry.createdBy !== 'string' || !entry.createdBy.trim()
        || !Number.isFinite(entry.balanceDeltaFC) || !Number.isFinite(entry.amountFC)
        || !Number.isFinite(Date.parse(String(entry.date)))) {
        throw new Error('Écriture comptable fournisseur incohérente.');
      }
      seen.add(entry.id);
      if ((payload.operation === 'payment' && entry.type !== 'payment')
        || (payload.operation === 'refund' && entry.type !== 'supplier_refund')) {
        throw new Error('Type d’écriture comptable fournisseur incompatible.');
      }
    }
    return payload;
  }

  if (mutation.entity === 'stockMovements') {
    if (payload.id !== mutation.documentId || payload.createdBy !== actor.uid) {
      throw new Error('Identité ou auteur du mouvement de stock incohérent.');
    }
    if (typeof payload.productId !== 'string'
      || !payload.productId.trim()
      || typeof payload.createdAt !== 'string'
      || !Number.isFinite(payload.quantityDelta)
      || payload.quantityDelta === 0
      || !['sale', 'refund', 'restock', 'adjustment'].includes(String(payload.reason))) {
      throw new Error('Contenu du mouvement de stock invalide.');
    }
    return payload;
  }

  if (!collections.has(mutation.entity)) {
    throw new Error(`Collection non prise en charge : ${mutation.entity}.`);
  }

  const storageId = mutation.entity === 'sales' && typeof payload.syncId === 'string'
    ? payload.syncId
    : payload.id;

  if (typeof storageId !== 'string' || storageId !== mutation.documentId) {
    throw new Error('L’identifiant technique du contenu ne correspond pas à la cible.');
  }
  if (typeof payload.id !== 'string' || !payload.id.trim()) {
    throw new Error('Identifiant métier manquant.');
  }
  return payload;
};

/**
 * Safe first-stage Firebase adapter.
 *
 * CREATE is idempotent and never overwrites an existing different document.
 * Product/customer/supplier UPDATE uses an expected revision in a Firestore transaction:
 * - matching revision: write the complete next document with revision + 1;
 * - exact already-applied retry: acknowledge idempotently;
 * - stale or missing document: reject as a conflict.
 * Other updates and all deletes remain disabled pending their own policies.
 * The coordinator invokes this adapter after identity and role checks.
 */
export const createFirebaseSyncAdapter = (database: Firestore = db): SyncAdapter => ({
  async apply(mutation, actor) {
    if (mutation.storeId !== actor.storeId) {
      throw new Error('La mutation ne correspond pas à la boutique authentifiée.');
    }
    const isCatalogUpdate = mutation.operation === 'update'
      && (mutation.entity === 'products' || mutation.entity === 'customers' || mutation.entity === 'suppliers');
    if (mutation.operation !== 'create' && !isCatalogUpdate) {
      throw new Error(
        'Synchronisation bloquée : seules les créations et les modifications versionnées de produits, clients et fournisseurs sont autorisées.'
      );
    }

    const payload = validatePayload(mutation, actor);
    const target = mutation.entity === 'settings'
      ? doc(database, 'stores', mutation.storeId, 'settings', 'main')
      : doc(database, 'stores', mutation.storeId, mutation.entity, mutation.documentId);

    await runTransaction(database, async (transaction) => {
      const snapshot = await transaction.get(target);
      if (mutation.operation === 'create') {
        if (snapshot.exists()) {
          if (samePayload(snapshot.data(), payload)) return;
          throw new Error(
            `Conflit de création : le document ${mutation.documentId} existe déjà avec un contenu différent.`
          );
        }
        transaction.set(target, payload);
        return;
      }

      const expectedRevision = mutation.expectedRevision;
      if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0) {
        throw new Error('Révision attendue absente ou invalide.');
      }
      if (!snapshot.exists()) {
        throw new Error(`Conflit de modification : le document ${mutation.documentId} n’existe plus.`);
      }
      const current = snapshot.data();
      const currentRevision = current.revision === undefined ? 0 : current.revision;
      if (!Number.isInteger(currentRevision) || currentRevision < 0) {
        throw new Error('Révision distante invalide : modification refusée.');
      }
      const nextPayload = { ...payload, revision: expectedRevision + 1 };
      if (currentRevision === expectedRevision + 1 && samePayload(current, nextPayload)) return;
      if (currentRevision !== expectedRevision) {
        throw new Error(
          `Conflit de révision : ${mutation.documentId} est en version ${currentRevision}, version attendue ${expectedRevision}.`
        );
      }
      transaction.set(target, nextPayload);
    });
  }
});
