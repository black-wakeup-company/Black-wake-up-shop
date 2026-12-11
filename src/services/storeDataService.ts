import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  onSnapshot,
  setDoc,
  updateDoc
} from 'firebase/firestore';
import { auth } from './firebase';
import type {
  Product,
  Customer,
  Sale,
  Expense,
  CashSession,
  Supplier,
  BoutiqueSettings,
  StockMovement
} from '../types/boutique';

const db = getFirestore(auth.app);

export type StoreCollection =
  | 'products'
  | 'customers'
  | 'sales'
  | 'expenses'
  | 'cashSessions'
  | 'suppliers';

export interface StoreDocumentMap {
  products: Product;
  customers: Customer;
  sales: Sale;
  expenses: Expense;
  cashSessions: CashSession;
  suppliers: Supplier;
}

const requireAuthenticatedUser = (user?: User): User => {
  const currentUser = auth.currentUser;
  if (!currentUser || (user && currentUser.uid !== user.uid)) {
    throw new Error('Une session authentifiée est nécessaire pour accéder aux données.');
  }
  return currentUser;
};

const requireStoreId = (storeId: string): string => {
  const normalized = storeId.trim();
  if (!normalized || normalized.includes('/')) {
    throw new Error('Identifiant de boutique invalide.');
  }
  return normalized;
};

const storeCollectionRef = (storeId: string, name: StoreCollection) => {
  return collection(db, 'stores', requireStoreId(storeId), name);
};

const assertDocumentIdentity = (data: Record<string, unknown>, expectedId: string, name: StoreCollection) => {
  // New sales use syncId as their Firestore document key. Older sales keep
  // their receipt number as the key, so both formats remain readable.
  const storedId = name === 'sales' && typeof data.syncId === 'string'
    ? data.syncId
    : data.id;
  if (typeof storedId !== 'string' || storedId !== expectedId) {
    throw new Error(`Document ${expectedId} incohérent dans ${name} : son identifiant technique ne correspond pas.`);
  }
};

const getStorageId = <T extends StoreCollection>(name: T, item: StoreDocumentMap[T]): string => {
  const storageId = name === 'sales' && typeof (item as Sale).syncId === 'string'
    ? (item as Sale).syncId as string
    : item.id;
  if (!storageId || !storageId.trim() || storageId !== storageId.trim() || storageId.includes('/')) {
    throw new Error('Identifiant technique du document invalide.');
  }
  return storageId;
};

const storeDocumentRef = (storeId: string, name: StoreCollection, id: string) => {
  const normalizedId = id.trim();
  if (!normalizedId || normalizedId.includes('/')) {
    throw new Error('Identifiant de document invalide.');
  }
  return doc(storeCollectionRef(storeId, name), normalizedId);
};

/**
 * Tenant-scoped Firestore data access.
 *
 * Every operation is explicitly scoped below stores/{storeId}. Firestore
 * Security Rules remain the authority for membership and role permissions;
 * this client-side check is only a session sanity check, not authorization.
 *
 * Do not connect these methods to the UI until matching collection-specific
 * Firestore rules have been deployed and tested.
 */
export const storeDataService = {
  /**
   * Subscribe to tenant product snapshots so stock changes committed by other
   * devices are reflected without requiring a manual refresh.
   */
  subscribeProducts(
    storeId: string,
    user: User,
    onProducts: (products: Product[]) => void,
    onError: (error: Error) => void
  ): () => void {
    requireAuthenticatedUser(user);
    return onSnapshot(storeCollectionRef(storeId, 'products'), snapshot => {
      const products = snapshot.docs.map(item => {
        const data = item.data();
        assertDocumentIdentity(data, item.id, 'products');
        return data as Product;
      });
      onProducts(products);
    }, error => onError(error));
  },

  async list<T extends StoreCollection>(
    storeId: string,
    name: T,
    user?: User
  ): Promise<StoreDocumentMap[T][]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(storeCollectionRef(storeId, name));
    return snapshot.docs.map((item) => {
      const data = item.data();
      assertDocumentIdentity(data, item.id, name);
      return data as StoreDocumentMap[T];
    });
  },

  async get<T extends StoreCollection>(
    storeId: string,
    name: T,
    id: string,
    user?: User
  ): Promise<StoreDocumentMap[T] | null> {
    requireAuthenticatedUser(user);
    const normalizedId = id.trim();
    const snapshot = await getDoc(storeDocumentRef(storeId, name, normalizedId));
    if (!snapshot.exists()) return null;
    const data = snapshot.data();
    assertDocumentIdentity(data, normalizedId, name);
    return data as StoreDocumentMap[T];
  },

  async create<T extends StoreCollection>(
    storeId: string,
    name: T,
    item: StoreDocumentMap[T],
    user?: User
  ): Promise<void> {
    requireAuthenticatedUser(user);
    if (!item.id || !item.id.trim()) {
      throw new Error('Un identifiant métier est obligatoire pour créer ce document.');
    }
    if (item.id !== item.id.trim()) {
      throw new Error('L’identifiant métier ne doit pas contenir d’espaces au début ou à la fin.');
    }
    const storageId = getStorageId(name, item);
    await setDoc(storeDocumentRef(storeId, name, storageId), item);
  },

  async update<T extends StoreCollection>(
    storeId: string,
    name: T,
    id: string,
    changes: Partial<Omit<StoreDocumentMap[T], 'id'>>,
    user?: User
  ): Promise<void> {
    requireAuthenticatedUser(user);
    if (Object.prototype.hasOwnProperty.call(changes, 'id')) {
      throw new Error('L’identifiant d’un document ne peut pas être modifié.');
    }
    await updateDoc(storeDocumentRef(storeId, name, id), changes);
  },

  async remove<T extends StoreCollection>(
    storeId: string,
    name: T,
    id: string,
    user?: User
  ): Promise<void> {
    requireAuthenticatedUser(user);
    await deleteDoc(storeDocumentRef(storeId, name, id));
  },

  /**
   * Stock movements are append-only audit events. There is deliberately no
   * update/delete method: corrections must be represented by a new movement.
   */
  async listStockMovements(storeId: string, user?: User): Promise<StockMovement[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'stockMovements'));
    return snapshot.docs.map((item) => {
      const data = item.data();
      // A list may contain movements created by several active employees.
      if (data.id !== item.id || typeof data.createdBy !== 'string' || !data.createdBy) {
        throw new Error(`Mouvement de stock incohérent : ${item.id}.`);
      }
      return data as StockMovement;
    });
  },

  async createStockMovement(
    storeId: string,
    movement: StockMovement,
    user?: User
  ): Promise<void> {
    const currentUser = requireAuthenticatedUser(user);
    const id = movement.id.trim();
    if (!id || id !== movement.id || id.includes('/')) {
      throw new Error('Identifiant de mouvement invalide.');
    }
    if (!movement.productId.trim() || !Number.isFinite(movement.quantityDelta) || movement.quantityDelta === 0) {
      throw new Error('Les données du mouvement de stock sont invalides.');
    }
    if (movement.createdBy !== currentUser.uid) {
      throw new Error('Le créateur du mouvement doit correspondre au compte authentifié.');
    }
    if (!['sale', 'refund', 'restock', 'adjustment'].includes(movement.reason)) {
      throw new Error('Motif de mouvement de stock invalide.');
    }
    await setDoc(doc(db, 'stores', requireStoreId(storeId), 'stockMovements', id), movement);
  },



  /** Read immutable customer debt settlement events for balance hydration. */
  async listCustomerDebtOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'customerDebtOperations'));
    return snapshot.docs.map(item => {
      const value = item.data();
      if (value.id !== item.id || typeof value.customerId !== 'string' || !value.customerAfter) {
        throw new Error(`Règlement client incohérent : ${item.id}.`);
      }
      return value;
    });
  },

  /** Read immutable sale refund events for sale/customer hydration. */
  async listSaleRefundOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'saleRefundOperations'));
    return snapshot.docs.map(item => {
      const value = item.data();
      if (value.id !== item.id || !value.saleAfter || value.saleAfter.status !== 'refunded') {
        throw new Error(`Remboursement de vente incohérent : ${item.id}.`);
      }
      return value;
    });
  },

  /** Read immutable sale aggregates for idempotent sales/customer hydration. */
  async listSaleOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'saleOperations'));
    return snapshot.docs.map(item => {
      const value = item.data();
      if (value.id !== item.id || !value.sale || value.sale.syncId !== item.id
        || !Array.isArray(value.stockMovements)) {
        throw new Error(`Opération de vente incohérente : ${item.id}.`);
      }
      return value;
    });
  },

  /** Read immutable purchase receipt events for owner/manager hydration. */
  async listPurchaseReceiptOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'purchaseReceiptOperations'));
    return snapshot.docs.map(item => {
      const value = item.data();
      if (value.id !== item.id || value.idempotencyKey !== item.id) {
        throw new Error(`Réception fournisseur incohérente : ${item.id}.`);
      }
      return value;
    });
  },

  /** Read immutable purchase-order creation snapshots for owner/manager hydration. */
  async listPurchaseOrderOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'purchaseOrderOperations'));
    return snapshot.docs.map((item) => {
      const value = item.data();
      if (value.id !== item.id) throw new Error(`Commande fournisseur incohérente : ${item.id}.`);
      return value;
    });
  },

  /**
   * Read immutable supplier payment/refund aggregates. Firestore rules restrict
   * this collection to active owners and managers; the caller must still handle
   * permission denial without discarding local-only records.
   */
  async listSupplierFinancialOperations(
    storeId: string,
    user?: User
  ): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(
      db,
      'stores',
      requireStoreId(storeId),
      'supplierFinancialOperations'
    ));
    return snapshot.docs.map((item) => {
      const data = item.data();
      if (data.id !== item.id) {
        throw new Error(`Opération financière fournisseur incohérente : ${item.id}.`);
      }
      return data;
    });
  },

  /** Read immutable physical stocktake events for the active tenant. */
  async listStocktakeOperations(storeId: string, user?: User): Promise<Record<string, unknown>[]> {
    requireAuthenticatedUser(user);
    const snapshot = await getDocs(collection(db, 'stores', requireStoreId(storeId), 'stocktakeOperations'));
    return snapshot.docs.map(item => {
      const value = item.data();
      if (value.id !== item.id) throw new Error(`Inventaire physique incohérent : ${item.id}.`);
      return value;
    });
  },

  async getSettings(storeId: string, user?: User): Promise<BoutiqueSettings | null> {
    requireAuthenticatedUser(user);
    const snapshot = await getDoc(doc(db, 'stores', requireStoreId(storeId), 'settings', 'main'));
    return snapshot.exists() ? snapshot.data() as BoutiqueSettings : null;
  },

  async saveSettings(
    storeId: string,
    settings: BoutiqueSettings,
    user?: User
  ): Promise<void> {
    requireAuthenticatedUser(user);
    await setDoc(doc(db, 'stores', requireStoreId(storeId), 'settings', 'main'), settings);
  }
};
