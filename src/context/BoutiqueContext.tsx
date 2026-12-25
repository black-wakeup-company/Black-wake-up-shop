import React, { createContext, useContext, useState, useEffect } from 'react';
import { getScopedStorageKey } from '../utils/tenantStorage';
import { mergeRestoredSettings } from '../utils/mergeRestoredSettings';
import { mergeTenantSettings } from '../utils/mergeTenantSettings';
import { verifyStoreAdminPin, saveStoreAdminPin } from '../services/adminPinService';
import { auth } from '../services/firebase';
import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { createSyncCoordinator } from '../services/syncCoordinator';
import { createFirebaseSyncAdapter } from '../services/firebaseSyncAdapter';
import { requestSyncNow, startSyncNetworkMonitor } from '../services/syncNetworkMonitor';
import { syncOutbox } from '../services/syncOutbox';
import { purchaseReceiptJournal } from '../services/purchaseReceiptJournal';
import { supplierFinancialJournal } from '../services/supplierFinancialJournal';
import { planPurchaseReceipt } from '../services/purchaseReceiptPlanner';
import { planPurchaseOrder, PurchaseOrderLineInput } from '../services/purchaseOrderPlanner';
import { planSupplierPayment } from '../services/supplierPaymentPlanner';
import { planSupplierRefund } from '../services/supplierRefundPlanner';
import { buildCatalogCreateMutation, buildCatalogUpdateMutation } from '../services/catalogSyncMutations';
import { buildFinancialCreateMutation, buildFinancialUpdateMutation, buildFinancialDeleteMutation } from '../services/financialSyncMutations';
import { buildSupplierFinancialSyncMutation } from '../services/supplierFinancialSyncMutation';
import { mergeSupplierFinancialOperations } from '../services/supplierFinancialHydration';
import { buildPurchaseOrderSyncMutation } from '../services/purchaseOrderSyncMutation';
import { mergePurchaseOrderOperations } from '../services/purchaseOrderHydration';
import { buildPurchaseReceiptSyncMutation } from '../services/purchaseReceiptSyncMutation';
import { mergePurchaseReceiptOperations } from '../services/purchaseReceiptHydration';
import { storeDataService } from '../services/storeDataService';
import { buildSaleOperationMutation } from '../services/saleOperationSyncMutation';
import { mergeRemoteProductSnapshots, mergeSaleOperations } from '../services/saleOperationHydration';
import { buildCustomerDebtSyncMutation } from '../services/customerDebtSyncMutation';
import { mergeCustomerDebtOperations } from '../services/customerDebtHydration';
import { buildSaleRefundSyncMutation } from '../services/saleRefundSyncMutation';
import { buildStockAdjustmentMutation } from '../services/stockAdjustmentSyncMutation';
import { buildStocktakeMutation, StocktakeCountLine } from '../services/stocktakeSyncMutation';
import { mergeSaleRefundOperations } from '../services/saleRefundHydration';
import { mergeStocktakeOperations, StocktakeHistoryOperation } from '../services/stocktakeHydration';
import { createAdminPinVerifier, verifyAdminPin } from '../utils/adminPinCrypto';
import { migrateCashierPin, verifyCashierPin } from '../utils/cashierPin';
import { canPerformManagementAction, isEligibleStaffAdministrator, isLastActiveAdministrator, ManagementCapability } from '../utils/accessControl';
import {
  Product,
  CartItem,
  Customer,
  Sale,
  Expense,
  CashSession,
  BoutiqueSettings,
  PaymentMethod,
  Cashier,
  WorkspaceMode,
  Supplier,
  PurchaseOrder,
  PurchaseReceipt,
  SupplierPayment,
  SupplierRefund,
  SupplierLedgerEntry,
  SupplierPaymentMethod,
  SupplierTransactionAllocation,
  TransactionCurrency
} from '../types/boutique';
import {
  DEFAULT_PRODUCTS,
  DEFAULT_CUSTOMERS,
  DEFAULT_EXPENSES,
  DEFAULT_SALES,
  DEFAULT_SETTINGS,
  DEFAULT_CASHIERS
} from '../data/defaultData';

export interface ToastMessage {
  id: string;
  type: 'success' | 'info' | 'warning' | 'error';
  message: string;
}

interface BoutiqueContextType {
  saleRecoveryReady: boolean;
  // Workspace Mode (Caisse vs Admin)
  workspaceMode: WorkspaceMode;
  setWorkspaceMode: (mode: WorkspaceMode) => void;
  isAdminUnlocked: boolean;
  unlockAdmin: (pin: string) => Promise<boolean>;
  needsAdminPinSetup: boolean;
  setAdminPin: (pin: string) => Promise<void>;
  lockAdmin: () => void;

  // Screen Lock (Code de verrouillage)
  isScreenLocked: boolean;
  lockScreen: () => void;
  unlockScreen: (pin: string) => Promise<boolean>;
  canUnlockScreenAsOwner: boolean;
  unlockScreenAsOwner: () => void;

  // Currency & Taux du jour
  exchangeRateUSD: number;
  updateExchangeRate: (rate: number) => void;
  convertFCToUSD: (amountFC: number) => number;
  convertUSDToFC: (amountUSD: number) => number;
  formatMoneyFC: (amountFC: number) => string;
  formatMoneyUSD: (amountUSD: number) => string;

  // Cashiers / Staff
  cashiers: Cashier[];
  activeCashier: Cashier;
  setActiveCashier: (c: Cashier) => void;
  addCashier: (c: Omit<Cashier, 'id' | 'pinVerifier'> & { pin: string }) => Promise<void>;
  updateCashier: (id: string, c: Partial<Omit<Cashier, 'pinVerifier'>>) => Promise<void>;
  deleteCashier: (id: string) => void;

  // Products
  products: Product[];
  addProduct: (product: Omit<Product, 'id' | 'createdAt'>) => void;
  updateProduct: (id: string, product: Partial<Product>) => void;
  deleteProduct: (id: string) => void;
  adjustStock: (id: string, delta: number, reason?: string) => Promise<void>;
  completeStocktake: (counts: StocktakeCountLine[], reason: string) => Promise<void>;
  stocktakeHistory: StocktakeHistoryOperation[];
  canViewStocktakeHistory: boolean;

  // Cart / POS
  cart: CartItem[];
  selectedCustomer: Customer | null;
  setSelectedCustomer: (cust: Customer | null) => void;
  addToCart: (product: Product, quantity?: number) => void;
  updateCartQuantity: (productId: string, quantity: number) => void;
  removeFromCart: (productId: string) => void;
  clearCart: () => void;
  setCartItemDiscount: (productId: string, discountPercentage: number) => void;
  cartGlobalDiscount: number;
  setCartGlobalDiscount: (discount: number) => void;

  // Customers
  customers: Customer[];
  addCustomer: (cust: Omit<Customer, 'id' | 'totalSpent' | 'ordersCount' | 'loyaltyPoints' | 'debtBalance' | 'createdAt'>) => Customer;
  updateCustomer: (id: string, cust: Partial<Customer>) => void;
  settleCustomerDebt: (customerId: string, amount: number) => Promise<void>;

  // Sales
  sales: Sale[];
  completeSale: (params: {
    paymentMethod: PaymentMethod;
    paidInCurrency?: 'FC' | 'USD';
    exchangeRateUsed?: number;
    amountReceived: number;
    changeGiven?: number;
    changeCurrency?: 'FC' | 'USD';
    notes?: string;
  }) => Promise<Sale | null>;
  refundSale: (saleId: string) => Promise<void>;
  lastCompletedSale: Sale | null;
  setLastCompletedSale: (sale: Sale | null) => void;

  // Expenses
  expenses: Expense[];
  addExpense: (expense: Omit<Expense, 'id'>) => Promise<void>;
  deleteExpense: (id: string) => Promise<void>;

  // Suppliers and procurement
  suppliers: Supplier[];
  addSupplier: (supplier: Omit<Supplier, 'id' | 'createdAt' | 'updatedAt'>) => Supplier | null;
  updateSupplier: (id: string, fields: Partial<Supplier>) => void;
  archiveSupplier: (id: string) => void;
  purchaseOrders: PurchaseOrder[];
  createPurchaseOrder: (input: { supplierId: string; lines: PurchaseOrderLineInput[]; currency: 'FC' | 'USD'; exchangeRateUsed: number; expectedDate?: string; notes?: string }) => PurchaseOrder | null;
  purchaseReceipts: PurchaseReceipt[];
  receivePurchaseOrder: (input: { orderId: string; quantities: Record<string, number>; notes?: string }) => Promise<PurchaseReceipt | null>;
  supplierPayments: SupplierPayment[];
  recordSupplierPayment: (input: { supplierId: string; amount: number; currency: TransactionCurrency; paymentMethod: SupplierPaymentMethod; allocations: SupplierTransactionAllocation[]; reference?: string; notes?: string }) => Promise<SupplierPayment | null>;
  recordSupplierRefund: (input: { supplierId: string; amount: number; currency: TransactionCurrency; paymentMethod: SupplierPaymentMethod; allocations: SupplierTransactionAllocation[]; relatedPaymentId?: string; reference?: string; reason?: string; notes?: string }) => Promise<SupplierRefund | null>;
  supplierRefunds: SupplierRefund[];
  supplierLedgerEntries: SupplierLedgerEntry[];

  // Cash Register Session
  cashSession: CashSession;
  openCashSession: (openingAmount: number) => Promise<void>;
  closeCashSession: (actualAmount: number, notes?: string) => Promise<void>;

  // Settings & Utilities
  settings: BoutiqueSettings;
  updateSettings: (newSettings: Partial<BoutiqueSettings>) => void;
  formatMoney: (amount: number, currencyOverride?: 'FC' | 'USD') => string;
  exportDatabaseJSON: () => void;
  getDatabaseSnapshotJSON: () => string;
  importDatabaseJSON: (jsonData: string) => Promise<boolean>;
  resetAllData: () => void;

  // Feedback Notifications
  toasts: ToastMessage[];
  showToast: (message: string, type?: ToastMessage['type']) => void;
  removeToast: (id: string) => void;
}

const BoutiqueContext = createContext<BoutiqueContextType | undefined>(undefined);

const STORAGE_KEYS = {
  WORKSPACE_MODE: 'boutiquepro_workspace_mode_v2',
  CASHIERS: 'boutiquepro_cashiers_v2',
  ACTIVE_CASHIER: 'boutiquepro_active_cashier_v2',
  PRODUCTS: 'boutiquepro_products_v2',
  CUSTOMERS: 'boutiquepro_customers_v2',
  SALES: 'boutiquepro_sales_v2',
  EXPENSES: 'boutiquepro_expenses_v2',
  SUPPLIERS: 'boutiquepro_suppliers_v1',
  PURCHASE_ORDERS: 'boutiquepro_purchase_orders_v1',
  PURCHASE_RECEIPTS: 'boutiquepro_purchase_receipts_v1',
  SUPPLIER_PAYMENTS: 'boutiquepro_supplier_payments_v1',
  SUPPLIER_REFUNDS: 'boutiquepro_supplier_refunds_v1',
  SUPPLIER_LEDGER: 'boutiquepro_supplier_ledger_v1',
  STOCKTAKE_HISTORY: 'boutiquepro_stocktake_history_v1',
  SETTINGS: 'boutiquepro_settings_v2',
  CASH_SESSION: 'boutiquepro_cash_session_v2'
};



const createEmptySettings = (): BoutiqueSettings => ({
  ...DEFAULT_SETTINGS,
  boutiqueName: 'Ma boutique',
  slogan: '',
  address: '',
  phone: '',
  email: '',
  nifOrSiret: '',
  receiptFooterMessage: 'Merci pour votre confiance !',
  cashierName: 'Propriétaire',
  adminPin: ''
});

const createOwnerCashier = (storeId: string): Cashier => ({
  id: `owner-${storeId}`,
  name: 'Propriétaire',
  role: 'admin',
  active: true,
  avatarColor: 'bg-emerald-600'
});

const createEmptyCashSession = (): CashSession => ({
  id: `sess-${Date.now()}`,
  openedAt: new Date().toISOString(),
  openingAmount: 0,
  cashierName: 'Propriétaire',
  status: 'closed'
});

export const BoutiqueProvider: React.FC<{ children: React.ReactNode; storeId?: string; initialSettings?: Partial<BoutiqueSettings> }> = ({ children, storeId, initialSettings }) => {
  const isTenant = Boolean(storeId);
  const storageKey = (key: keyof typeof STORAGE_KEYS) => getScopedStorageKey(key, storeId, STORAGE_KEYS[key]);
  // Workspace Mode (caisse vs admin)
  const [workspaceMode, setWorkspaceModeState] = useState<WorkspaceMode>(() => {
    try {
      const saved = localStorage.getItem(storageKey('WORKSPACE_MODE'));
      return (saved as WorkspaceMode) || 'caisse';
    } catch {
      return 'caisse';
    }
  });

  const [isAdminUnlocked, setIsAdminUnlocked] = useState(false);
  const [isScreenLocked, setIsScreenLocked] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey('WORKSPACE_MODE') + ':locked') === 'true';
    } catch {
      return false;
    }
  });

  const lockScreen = () => {
    setIsScreenLocked(true);
    try {
      localStorage.setItem(storageKey('WORKSPACE_MODE') + ':locked', 'true');
    } catch (e) {
      console.warn(e);
    }
    showToast('Écran de caisse verrouillé', 'info');
  };

  const unlockScreen = async (pin: string): Promise<boolean> => {
    if (!securityReady) return false;
    const cleanPin = pin.trim();
    const isCashierPin = await verifyCashierPin(cleanPin, activeCashier).catch(() => false);
    const adminPinValid = isCashierPin
      ? false
      : isTenant && storeId && auth.currentUser
        ? await verifyStoreAdminPin(auth.currentUser, storeId, cleanPin).catch(() => false)
        : !isTenant && settings.adminPinVerifier
          ? await verifyAdminPin(cleanPin, settings.adminPinVerifier).catch(() => false)
          : false;

    if (isCashierPin || adminPinValid) {
      setIsScreenLocked(false);
      try {
        localStorage.setItem(storageKey('WORKSPACE_MODE') + ':locked', 'false');
      } catch (e) {
        console.warn(e);
      }
      showToast(`Déverrouillé (${adminPinValid ? 'Mode Administrateur' : activeCashier.name})`, 'success');
      return true;
    } else {
      showToast('Code PIN incorrect. Veuillez réessayer.', 'error');
      return false;
    }
  };

  // This provider is mounted only after the verified Google owner passes OwnerGate.
  // Allow that authenticated owner to recover a locked tenant workspace when no cashier PIN exists.
  const canUnlockScreenAsOwner = Boolean(
    isTenant
    && storeId
    && auth.currentUser
    && auth.currentUser.emailVerified
    && auth.currentUser.uid === storeId
  );

  const unlockScreenAsOwner = () => {
    const owner = auth.currentUser;
    if (!isTenant || !storeId || !owner || !owner.emailVerified || owner.uid !== storeId) {
      showToast('Une session Google vérifiée du propriétaire est nécessaire pour cette action.', 'error');
      return;
    }
    setIsScreenLocked(false);
    try {
      localStorage.setItem(storageKey('WORKSPACE_MODE') + ':locked', 'false');
    } catch (e) {
      console.warn(e);
    }
    showToast('Caisse déverrouillée depuis votre session propriétaire Google.', 'success');
  };

  // Cashiers
  const [cashiers, setCashiers] = useState<Cashier[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('CASHIERS'));
      return saved ? JSON.parse(saved) : (isTenant && storeId ? [createOwnerCashier(storeId)] : DEFAULT_CASHIERS);
    } catch {
      return isTenant && storeId ? [createOwnerCashier(storeId)] : DEFAULT_CASHIERS;
    }
  });

  const [activeCashier, setActiveCashierState] = useState<Cashier>(() => {
    try {
      const saved = localStorage.getItem(storageKey('ACTIVE_CASHIER'));
      if (saved) {
        const parsed = JSON.parse(saved);
        const match = cashiers.find((cashier) => cashier.id === parsed.id)
          || (isTenant && storeId && parsed.id === `owner-${storeId}` ? createOwnerCashier(storeId) : undefined);
        if (match) return match;
      }
      return isTenant && storeId ? createOwnerCashier(storeId) : DEFAULT_CASHIERS[0];
    } catch {
      return isTenant && storeId ? createOwnerCashier(storeId) : DEFAULT_CASHIERS[0];
    }
  });

  // Products
  const [products, setProducts] = useState<Product[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('PRODUCTS'));
      return saved ? JSON.parse(saved) : (isTenant ? [] : DEFAULT_PRODUCTS);
    } catch {
      return isTenant ? [] : DEFAULT_PRODUCTS;
    }
  });

  // Customers
  const [customers, setCustomers] = useState<Customer[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('CUSTOMERS'));
      return saved ? JSON.parse(saved) : (isTenant ? [] : DEFAULT_CUSTOMERS);
    } catch {
      return isTenant ? [] : DEFAULT_CUSTOMERS;
    }
  });

  // Sales
  const [sales, setSales] = useState<Sale[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('SALES'));
      return saved ? JSON.parse(saved) : (isTenant ? [] : DEFAULT_SALES);
    } catch {
      return isTenant ? [] : DEFAULT_SALES;
    }
  });

  // Expenses
  const [expenses, setExpenses] = useState<Expense[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('EXPENSES'));
      return saved ? JSON.parse(saved) : (isTenant ? [] : DEFAULT_EXPENSES);
    } catch {
      return isTenant ? [] : DEFAULT_EXPENSES;
    }
  });

  // Supplier and procurement records; each key is scoped to the active boutique.
  const [suppliers, setSuppliers] = useState<Supplier[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('SUPPLIERS'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('PURCHASE_ORDERS'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [purchaseReceipts, setPurchaseReceipts] = useState<PurchaseReceipt[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('PURCHASE_RECEIPTS'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [supplierPayments, setSupplierPayments] = useState<SupplierPayment[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('SUPPLIER_PAYMENTS'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [supplierRefunds, setSupplierRefunds] = useState<SupplierRefund[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('SUPPLIER_REFUNDS'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [supplierLedgerEntries, setSupplierLedgerEntries] = useState<SupplierLedgerEntry[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('SUPPLIER_LEDGER'));
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const [canViewStocktakeHistory, setCanViewStocktakeHistory] = useState(!isTenant);
  const [stocktakeHistory, setStocktakeHistory] = useState<StocktakeHistoryOperation[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey('STOCKTAKE_HISTORY'));
      return saved ? mergeStocktakeOperations([], JSON.parse(saved)) : [];
    } catch { return []; }
  });

  // Settings
  const [settings, setSettings] = useState<BoutiqueSettings>(() => {
    const baseSettings = { ...(isTenant ? createEmptySettings() : DEFAULT_SETTINGS), ...(initialSettings || {}) };
    try {
      const saved = localStorage.getItem(storageKey('SETTINGS'));
      if (!saved) return baseSettings;
      const restored = mergeTenantSettings(baseSettings, JSON.parse(saved), isTenant);
      return isTenant ? { ...restored, adminPin: '' } : restored;
    } catch {
      return baseSettings;
    }
  });

  const [securityReady, setSecurityReady] = useState(false);
  const [saleRecoveryReady, setSaleRecoveryReady] = useState(!isTenant);

  // Cash Session
  const [cashSession, setCashSession] = useState<CashSession>(() => {
    try {
      const saved = localStorage.getItem(storageKey('CASH_SESSION'));
      return saved ? JSON.parse(saved) : (isTenant ? createEmptyCashSession() : {
        id: 'sess-today', openedAt: new Date().toISOString(), openingAmount: 150.0,
        cashierName: DEFAULT_SETTINGS.cashierName, status: 'open'
      });
    } catch {
      return isTenant ? createEmptyCashSession() : {
        id: 'sess-today', openedAt: new Date().toISOString(), openingAmount: 150.0,
        cashierName: DEFAULT_SETTINGS.cashierName, status: 'open'
      };
    }
  });

  // Cart & POS transient state
  const [cart, setCart] = useState<CartItem[]>([]);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [cartGlobalDiscount, setCartGlobalDiscountState] = useState<number>(0);
  const [lastCompletedSale, setLastCompletedSale] = useState<Sale | null>(null);

  // Toast feedback
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const showToast = (message: string, type: ToastMessage['type'] = 'info') => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2, 6);
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      removeToast(id);
    }, 3500);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Deliver queued sale and stock events only after local recovery and identity checks.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    const database = getFirestore(auth.app);
    const coordinator = createSyncCoordinator(async () => {
      const user = auth.currentUser;
      if (!user) return null;
      const token = await user.getIdTokenResult();
      const membershipSnapshot = await getDoc(
        doc(database, 'stores', storeId, 'members', user.uid)
      );
      if (!membershipSnapshot.exists()) return null;
      const membership = membershipSnapshot.data();
      const role = membership.role;
      if (role !== 'owner' && role !== 'manager' && role !== 'cashier') return null;
      return {
        uid: user.uid,
        emailVerified: token.claims.email_verified === true && user.emailVerified,
        storeId,
        role,
        active: membership.active === true
      };
    }, createFirebaseSyncAdapter(database));

    return startSyncNetworkMonitor(async () => {
      const result = await coordinator.synchronize(storeId);
      if (result.conflicts > 0) {
        showToast(
          `${result.conflicts} conflit(s) de synchronisation : modification distante suspendue pour éviter d’écraser les données récentes.`,
          'warning'
        );
      } else if (result.failed > 0) {
        showToast(
          `${result.failed} opération(s) en attente de synchronisation. Elles seront réessayées automatiquement.`,
          'warning'
        );
      }
    }, {
      online: typeof navigator !== 'undefined' ? navigator.onLine : false,
      visible: typeof document !== 'undefined' ? document.visibilityState === 'visible' : false,
      windowTarget: window,
      documentTarget: document
    });
  }, [isTenant, storeId, saleRecoveryReady]);

  // Migrate legacy plaintext PINs before any security-sensitive state is persisted.
  // Replay durable sale snapshots before allowing another checkout.
  useEffect(() => {
    if (!isTenant || !storeId) {
      setSaleRecoveryReady(true);
      return;
    }
    let cancelled = false;
    setSaleRecoveryReady(false);
    const recoverCommittedSales = async () => {
      try {
        const records = await syncOutbox.listPendingSaleCommits(storeId);
        for (const record of records) {
          if (cancelled) return;
          const recoveredProducts = record.products as Product[];
          const recoveredCustomers = record.customers as Customer[];
          const recoveredSales = record.sales as Sale[];
          localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(recoveredProducts));
          localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(recoveredCustomers));
          localStorage.setItem(storageKey('SALES'), JSON.stringify(recoveredSales));
          setProducts(recoveredProducts);
          setCustomers(recoveredCustomers);
          setSales(recoveredSales);
          await syncOutbox.completeSaleCommit(storeId, record.syncId);
        }

        const refundRecords = await syncOutbox.listPendingSaleRefunds(storeId);
        for (const record of refundRecords) {
          if (cancelled) return;
          const recoveredProducts = record.products as Product[];
          const recoveredCustomers = record.customers as Customer[];
          const recoveredSales = record.sales as Sale[];
          localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(recoveredProducts));
          localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(recoveredCustomers));
          localStorage.setItem(storageKey('SALES'), JSON.stringify(recoveredSales));
          setProducts(recoveredProducts);
          setCustomers(recoveredCustomers);
          setSales(recoveredSales);
          requestSyncNow();
          await syncOutbox.completeSaleRefund(storeId, record.refundId);
        }

        // Purchase receipt snapshots are replayed after sale snapshots in journal order.
        // The journal is removed only after every affected local collection is persisted.
        const purchaseRecords = await purchaseReceiptJournal.listPending(storeId);
        for (const record of purchaseRecords) {
          if (cancelled) return;
          const recoveredProducts = record.products as Product[];
          const recoveredOrder = record.order as unknown as PurchaseOrder;
          const recoveredReceipt = record.receipt as unknown as PurchaseReceipt;
          const recoveredLedgerEntry = record.ledgerEntry as unknown as SupplierLedgerEntry;
          const currentOrders = JSON.parse(localStorage.getItem(storageKey('PURCHASE_ORDERS')) || '[]') as PurchaseOrder[];
          const currentReceipts = JSON.parse(localStorage.getItem(storageKey('PURCHASE_RECEIPTS')) || '[]') as PurchaseReceipt[];
          const currentLedger = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[];
          const nextOrders = [...currentOrders.filter(item => item.id !== recoveredOrder.id), recoveredOrder];
          const nextReceipts = currentReceipts.some(item => item.idempotencyKey === recoveredReceipt.idempotencyKey)
            ? currentReceipts
            : [...currentReceipts, recoveredReceipt];
          const nextLedger = currentLedger.some(item => item.id === recoveredLedgerEntry.id)
            ? currentLedger
            : [...currentLedger, recoveredLedgerEntry];

          localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(recoveredProducts));
          localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(nextOrders));
          localStorage.setItem(storageKey('PURCHASE_RECEIPTS'), JSON.stringify(nextReceipts));
          localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
          setProducts(recoveredProducts);
          setPurchaseOrders(nextOrders);
          setPurchaseReceipts(nextReceipts);
          setSupplierLedgerEntries(nextLedger);
          const receiptActorUid = auth.currentUser?.uid;
          if (!receiptActorUid) throw new Error('Session Firebase absente pendant la reprise de la réception fournisseur.');
          await syncOutbox.enqueue(buildPurchaseReceiptSyncMutation({
            storeId, actorUid: receiptActorUid,
            receipt: recoveredReceipt, order: recoveredOrder,
            products: recoveredProducts, productsBefore: record.productsBefore as Product[],
            ledgerEntry: recoveredLedgerEntry
          }));
          requestSyncNow();
          await purchaseReceiptJournal.complete(storeId, record.idempotencyKey);
        }

        // Replay supplier payments/refunds and their ledger rows as one recoverable local unit.
        const supplierRecords = await supplierFinancialJournal.listPending(storeId);
        for (const record of supplierRecords) {
          if (cancelled) return;
          const currentPayments = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_PAYMENTS')) || '[]') as SupplierPayment[];
          const currentRefunds = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_REFUNDS')) || '[]') as SupplierRefund[];
          const currentLedger = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[];
          const transactionId = record.idempotencyKey;
          const nextPayments = record.operation === 'payment'
            ? [record.transaction as unknown as SupplierPayment, ...currentPayments.filter(item => item.id !== transactionId)]
            : currentPayments;
          const nextRefunds = record.operation === 'refund'
            ? [record.transaction as unknown as SupplierRefund, ...currentRefunds.filter(item => item.id !== transactionId)]
            : currentRefunds;
          const nextLedger = [
            ...currentLedger.filter(item => !record.ledgerEntries.some(entry => entry.id === item.id)),
            ...record.ledgerEntries as unknown as SupplierLedgerEntry[]
          ];
          localStorage.setItem(storageKey('SUPPLIER_PAYMENTS'), JSON.stringify(nextPayments));
          localStorage.setItem(storageKey('SUPPLIER_REFUNDS'), JSON.stringify(nextRefunds));
          localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
          setSupplierPayments(nextPayments);
          setSupplierRefunds(nextRefunds);
          setSupplierLedgerEntries(nextLedger);
          const syncActorUid = auth.currentUser?.uid;
          if (!syncActorUid) throw new Error('Session Firebase absente pendant la reprise du paiement fournisseur.');
          await syncOutbox.enqueue(buildSupplierFinancialSyncMutation({
            storeId,
            actorUid: syncActorUid,
            operation: record.operation,
            transaction: record.transaction as unknown as SupplierPayment | SupplierRefund,
            ledgerEntries: record.ledgerEntries as unknown as SupplierLedgerEntry[]
          }));
          requestSyncNow();
          await supplierFinancialJournal.complete(storeId, record.idempotencyKey);
        }
        if (!cancelled) setSaleRecoveryReady(true);
      } catch (error) {
        console.error('Sale journal recovery failed', error);
        if (!cancelled) {
          setSaleRecoveryReady(false);
          showToast('Restauration de vente inachevée : encaissement temporairement bloqué.', 'error');
        }
      }
    };
    void recoverCommittedSales();
    return () => { cancelled = true; };
  }, [isTenant, storeId]);


  // Hydrate tenant expenses and the latest cash session without replacing newer local revisions.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    let cancelled = false;
    let inFlight = false;
    const hydrateFinancialRecords = async () => {
      if (cancelled || inFlight) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) return;
      inFlight = true;
      try {
        const membershipSnapshot = await getDoc(doc(getFirestore(auth.app), 'stores', storeId, 'members', user.uid));
        if (!membershipSnapshot.exists()) return;
        const membership = membershipSnapshot.data();
        if (membership.active !== true) return;
        const canReadExpenses = ['owner', 'manager'].includes(String(membership.role));
        const [remoteExpenses, remoteSessions, pendingMutations] = await Promise.all([
          canReadExpenses ? storeDataService.list(storeId, 'expenses', user) : Promise.resolve([] as Expense[]),
          storeDataService.list(storeId, 'cashSessions', user),
          syncOutbox.listPending(storeId)
        ]);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;

        if (canReadExpenses) {
          const locallyDeleted = new Set(pendingMutations
            .filter(mutation => mutation.entity === 'expenses' && mutation.operation === 'delete')
            .map(mutation => mutation.documentId));
          const localExpenses = JSON.parse(localStorage.getItem(storageKey('EXPENSES')) || '[]') as Expense[];
          const byId = new Map<string, Expense>();
          for (const expense of [...remoteExpenses, ...localExpenses]) {
            if (locallyDeleted.has(expense.id)) continue;
            const previous = byId.get(expense.id);
            if (!previous || (expense.revision ?? 0) >= (previous.revision ?? 0)) byId.set(expense.id, expense);
          }
          const mergedExpenses = [...byId.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
          if (cancelled || auth.currentUser?.uid !== user.uid) return;
          localStorage.setItem(storageKey('EXPENSES'), JSON.stringify(mergedExpenses));
          setExpenses(mergedExpenses);
        }

        if (remoteSessions.length) {
          const remoteLatest = [...remoteSessions].sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt))[0];
          const localSession = JSON.parse(localStorage.getItem(storageKey('CASH_SESSION')) || 'null') as CashSession | null;
          const localIsNewer = localSession && (
            Date.parse(localSession.openedAt) > Date.parse(remoteLatest.openedAt)
            || (localSession.id === remoteLatest.id && (localSession.revision ?? 0) > (remoteLatest.revision ?? 0))
          );
          const chosen = localIsNewer ? localSession : remoteLatest;
          if (cancelled || auth.currentUser?.uid !== user.uid) return;
          localStorage.setItem(storageKey('CASH_SESSION'), JSON.stringify(chosen));
          setCashSession(chosen);
        }
      } catch (error) {
        console.warn('Financial cloud hydration deferred; local records preserved.', error);
        if (!cancelled) showToast('Données financières distantes indisponibles : les données locales sont conservées.', 'warning');
      } finally {
        inFlight = false;
      }
    };
    void hydrateFinancialRecords();
    window.addEventListener('online', hydrateFinancialRecords);
    return () => {
      cancelled = true;
      window.removeEventListener('online', hydrateFinancialRecords);
    };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Hydrate immutable receipt events. Each event is merged idempotently with stock revisions.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    let cancelled = false;
    let inFlight = false;
    const hydratePurchaseReceipts = async () => {
      if (cancelled || inFlight) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) return;
      inFlight = true;
      try {
        const database = getFirestore(auth.app);
        const membershipSnapshot = await getDoc(doc(database, 'stores', storeId, 'members', user.uid));
        if (!membershipSnapshot.exists()) return;
        const membership = membershipSnapshot.data();
        if (membership.active !== true || !['owner', 'manager'].includes(String(membership.role))) return;
        const remote = await storeDataService.listPurchaseReceiptOperations(storeId, user);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        const merged = mergePurchaseReceiptOperations({
          products: JSON.parse(localStorage.getItem(storageKey('PRODUCTS')) || '[]') as Product[],
          orders: JSON.parse(localStorage.getItem(storageKey('PURCHASE_ORDERS')) || '[]') as PurchaseOrder[],
          receipts: JSON.parse(localStorage.getItem(storageKey('PURCHASE_RECEIPTS')) || '[]') as PurchaseReceipt[],
          ledger: JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[]
        }, remote);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(merged.products));
        localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(merged.orders));
        localStorage.setItem(storageKey('PURCHASE_RECEIPTS'), JSON.stringify(merged.receipts));
        localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(merged.ledger));
        setProducts(merged.products); setPurchaseOrders(merged.orders);
        setPurchaseReceipts(merged.receipts); setSupplierLedgerEntries(merged.ledger);
      } catch (error) {
        console.warn('Purchase receipt cloud hydration deferred; local data preserved.', error);
        if (!cancelled) showToast('Réceptions fournisseurs distantes indisponibles ou en conflit : les données locales sont conservées.', 'warning');
      } finally { inFlight = false; }
    };
    void hydratePurchaseReceipts();
    window.addEventListener('online', hydratePurchaseReceipts);
    return () => { cancelled = true; window.removeEventListener('online', hydratePurchaseReceipts); };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Hydrate immutable physical stocktake events for owner/manager history views.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) { if (!isTenant) setCanViewStocktakeHistory(true); return; }
    let cancelled = false;
    let inFlight = false;
    setCanViewStocktakeHistory(false);
    const hydrateStocktakes = async () => {
      if (cancelled || inFlight) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) { setCanViewStocktakeHistory(false); return; }
      inFlight = true;
      try {
        const database = getFirestore(auth.app);
        const membershipSnapshot = await getDoc(doc(database, 'stores', storeId, 'members', user.uid));
        if (!membershipSnapshot.exists()) { setCanViewStocktakeHistory(false); return; }
        const membership = membershipSnapshot.data();
        if (membership.active !== true || !['owner', 'manager'].includes(String(membership.role))) { setCanViewStocktakeHistory(false); return; }
        setCanViewStocktakeHistory(true);
        const remote = await storeDataService.listStocktakeOperations(storeId, user);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        const local = JSON.parse(localStorage.getItem(storageKey('STOCKTAKE_HISTORY')) || '[]') as StocktakeHistoryOperation[];
        const merged = mergeStocktakeOperations(local, remote);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        localStorage.setItem(storageKey('STOCKTAKE_HISTORY'), JSON.stringify(merged));
        setStocktakeHistory(merged);
      } catch (error) {
        console.warn('Stocktake history hydration deferred; local history preserved.', error);
        if (!cancelled) showToast('Historique des inventaires distant indisponible ou incohérent : les données locales sont conservées.', 'warning');
      } finally { inFlight = false; }
    };
    void hydrateStocktakes();
    window.addEventListener('online', hydrateStocktakes);
    return () => { cancelled = true; window.removeEventListener('online', hydrateStocktakes); };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Hydrate atomic sale events so remote sales and customer balances converge on every device.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    let cancelled = false;
    let inFlight = false;
    const hydrateSales = async () => {
      if (cancelled || inFlight) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) return;
      inFlight = true;
      try {
        const [remoteSales, remoteDebtOperations, remoteRefundOperations, remoteProducts] = await Promise.all([
          storeDataService.listSaleOperations(storeId, user),
          storeDataService.listCustomerDebtOperations(storeId, user),
          storeDataService.listSaleRefundOperations(storeId, user),
          storeDataService.list(storeId, 'products', user)
        ]);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        const saleMerged = mergeSaleOperations({
          sales: JSON.parse(localStorage.getItem(storageKey('SALES')) || '[]') as Sale[],
          customers: JSON.parse(localStorage.getItem(storageKey('CUSTOMERS')) || '[]') as Customer[]
        }, remoteSales);
        const debtMerged = {
          sales: saleMerged.sales,
          customers: mergeCustomerDebtOperations(saleMerged.customers, remoteDebtOperations)
        };
        const merged = mergeSaleRefundOperations(debtMerged, remoteRefundOperations);
        const mergedProducts = mergeRemoteProductSnapshots(
          JSON.parse(localStorage.getItem(storageKey('PRODUCTS')) || '[]') as Product[],
          remoteProducts
        );
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(mergedProducts));
        localStorage.setItem(storageKey('SALES'), JSON.stringify(merged.sales));
        localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(merged.customers));
        setProducts(mergedProducts);
        setSales(merged.sales);
        setCustomers(merged.customers);
      } catch (error) {
        console.warn('Sale operation cloud hydration deferred; local data preserved.', error);
        if (!cancelled) showToast(
          'Ventes, soldes clients ou stocks distants incohérents : les données locales sont conservées.',
          'warning'
        );
      } finally {
        inFlight = false;
      }
    };
    void hydrateSales();
    window.addEventListener('online', hydrateSales);
    return () => {
      cancelled = true;
      window.removeEventListener('online', hydrateSales);
    };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Keep product quantities current across active devices. A newer remote
  // revision is merged; local revisions ahead of the cloud remain untouched
  // while their offline mutations are waiting to synchronize.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    const user = auth.currentUser;
    if (!user || !user.emailVerified) return;
    let cancelled = false;
    const unsubscribe = storeDataService.subscribeProducts(
      storeId,
      user,
      remoteProducts => {
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        try {
          const localProducts = JSON.parse(localStorage.getItem(storageKey('PRODUCTS')) || '[]') as Product[];
          const mergedProducts = mergeRemoteProductSnapshots(localProducts, remoteProducts);
          localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(mergedProducts));
          setProducts(mergedProducts);
        } catch (error) {
          console.warn('Remote product stock update deferred; local snapshots preserved.', error);
          showToast('Conflit de stock distant : les quantités locales sont conservées.', 'warning');
        }
      },
      error => {
        if (!cancelled) console.warn('Product stock subscription unavailable.', error);
      }
    );
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Read immutable supplier financial aggregates from the cloud after local journals
  // have been replayed. Local-only records are preserved; conflicting identities
  // are reported and never overwritten. Cashiers do not have access to this data.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    let cancelled = false;
    let inFlight = false;

    const hydrateSupplierFinancials = async () => {
      if (inFlight || cancelled) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) return;
      inFlight = true;
      try {
        const database = getFirestore(auth.app);
        const membershipSnapshot = await getDoc(doc(database, 'stores', storeId, 'members', user.uid));
        if (!membershipSnapshot.exists()) return;
        const membership = membershipSnapshot.data();
        if (membership.active !== true || !['owner', 'manager'].includes(String(membership.role))) return;

        const remoteOperations = await storeDataService.listSupplierFinancialOperations(storeId, user);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;

        // Read the latest persisted arrays rather than captured React state so
        // a concurrent local payment is not lost during the remote merge.
        const currentPayments = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_PAYMENTS')) || '[]') as SupplierPayment[];
        const currentRefunds = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_REFUNDS')) || '[]') as SupplierRefund[];
        const currentLedger = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[];
        const merged = mergeSupplierFinancialOperations({
          payments: currentPayments,
          refunds: currentRefunds,
          ledgerEntries: currentLedger
        }, remoteOperations);

        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        localStorage.setItem(storageKey('SUPPLIER_PAYMENTS'), JSON.stringify(merged.payments));
        localStorage.setItem(storageKey('SUPPLIER_REFUNDS'), JSON.stringify(merged.refunds));
        localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(merged.ledgerEntries));
        setSupplierPayments(merged.payments);
        setSupplierRefunds(merged.refunds);
        setSupplierLedgerEntries(merged.ledgerEntries);
      } catch (error) {
        console.warn('Supplier financial cloud hydration deferred; local data preserved.', error);
        if (!cancelled) showToast(
          'Lecture financière distante indisponible ou incohérente : les données locales sont conservées.',
          'warning'
        );
      } finally {
        inFlight = false;
      }
    };

    void hydrateSupplierFinancials();
    window.addEventListener('online', hydrateSupplierFinancials);
    return () => {
      cancelled = true;
      window.removeEventListener('online', hydrateSupplierFinancials);
    };
  }, [isTenant, storeId, saleRecoveryReady]);


  // Hydrate immutable cloud order snapshots without replacing local receipt progress.
  useEffect(() => {
    if (!isTenant || !storeId || !saleRecoveryReady) return;
    let cancelled = false;
    let inFlight = false;
    const hydratePurchaseOrders = async () => {
      if (inFlight || cancelled) return;
      const user = auth.currentUser;
      if (!user || !user.emailVerified) return;
      inFlight = true;
      try {
        const database = getFirestore(auth.app);
        const memberSnapshot = await getDoc(doc(database, 'stores', storeId, 'members', user.uid));
        if (!memberSnapshot.exists()) return;
        const member = memberSnapshot.data();
        if (member.active !== true || !['owner', 'manager'].includes(String(member.role))) return;
        const remote = await storeDataService.listPurchaseOrderOperations(storeId, user);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        const local = JSON.parse(localStorage.getItem(storageKey('PURCHASE_ORDERS')) || '[]') as PurchaseOrder[];
        const merged = mergePurchaseOrderOperations(local, remote);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(merged));
        setPurchaseOrders(merged);
      } catch (error) {
        console.warn('Purchase order cloud hydration deferred; local data preserved.', error);
        if (!cancelled) showToast('Commandes fournisseurs distantes indisponibles ou incohérentes : les données locales sont conservées.', 'warning');
      } finally {
        inFlight = false;
      }
    };
    void hydratePurchaseOrders();
    window.addEventListener('online', hydratePurchaseOrders);
    return () => {
      cancelled = true;
      window.removeEventListener('online', hydratePurchaseOrders);
    };
  }, [isTenant, storeId, saleRecoveryReady]);

  // Local (single-workspace) purchase recovery is independent from tenant sale recovery.
  useEffect(() => {
    if (isTenant) return;
    let cancelled = false;
    setSaleRecoveryReady(false);
    const recoverLocalPurchaseReceipts = async () => {
      try {
        const records = await purchaseReceiptJournal.listPending('local-workspace');
        for (const record of records) {
          if (cancelled) return;
          const recoveredProducts = record.products as unknown as Product[];
          const recoveredOrder = record.order as unknown as PurchaseOrder;
          const recoveredReceipt = record.receipt as unknown as PurchaseReceipt;
          const recoveredLedgerEntry = record.ledgerEntry as unknown as SupplierLedgerEntry;
          const currentOrders = JSON.parse(localStorage.getItem(storageKey('PURCHASE_ORDERS')) || '[]') as PurchaseOrder[];
          const currentReceipts = JSON.parse(localStorage.getItem(storageKey('PURCHASE_RECEIPTS')) || '[]') as PurchaseReceipt[];
          const currentLedger = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[];
          const nextOrders = [...currentOrders.filter(item => item.id !== recoveredOrder.id), recoveredOrder];
          const nextReceipts = currentReceipts.some(item => item.idempotencyKey === recoveredReceipt.idempotencyKey)
            ? currentReceipts : [...currentReceipts, recoveredReceipt];
          const nextLedger = currentLedger.some(item => item.id === recoveredLedgerEntry.id)
            ? currentLedger : [...currentLedger, recoveredLedgerEntry];
          localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(recoveredProducts));
          localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(nextOrders));
          localStorage.setItem(storageKey('PURCHASE_RECEIPTS'), JSON.stringify(nextReceipts));
          localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
          setProducts(recoveredProducts);
          setPurchaseOrders(nextOrders);
          setPurchaseReceipts(nextReceipts);
          setSupplierLedgerEntries(nextLedger);
          await purchaseReceiptJournal.complete('local-workspace', record.idempotencyKey);
        }

        const supplierRecords = await supplierFinancialJournal.listPending('local-workspace');
        for (const record of supplierRecords) {
          if (cancelled) return;
          const currentPayments = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_PAYMENTS')) || '[]') as SupplierPayment[];
          const currentRefunds = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_REFUNDS')) || '[]') as SupplierRefund[];
          const currentLedger = JSON.parse(localStorage.getItem(storageKey('SUPPLIER_LEDGER')) || '[]') as SupplierLedgerEntry[];
          const transactionId = record.idempotencyKey;
          const nextPayments = record.operation === 'payment'
            ? [record.transaction as unknown as SupplierPayment, ...currentPayments.filter(item => item.id !== transactionId)]
            : currentPayments;
          const nextRefunds = record.operation === 'refund'
            ? [record.transaction as unknown as SupplierRefund, ...currentRefunds.filter(item => item.id !== transactionId)]
            : currentRefunds;
          const nextLedger = [
            ...currentLedger.filter(item => !record.ledgerEntries.some(entry => entry.id === item.id)),
            ...record.ledgerEntries as unknown as SupplierLedgerEntry[]
          ];
          localStorage.setItem(storageKey('SUPPLIER_PAYMENTS'), JSON.stringify(nextPayments));
          localStorage.setItem(storageKey('SUPPLIER_REFUNDS'), JSON.stringify(nextRefunds));
          localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
          setSupplierPayments(nextPayments);
          setSupplierRefunds(nextRefunds);
          setSupplierLedgerEntries(nextLedger);
          await supplierFinancialJournal.complete('local-workspace', record.idempotencyKey);
        }
        if (!cancelled) setSaleRecoveryReady(true);
      } catch (error) {
        console.error('Local purchase receipt recovery failed', error);
        showToast('Récupération d’une réception interrompue : vérifiez les données locales avant de continuer.', 'error');
      }
    };
    void recoverLocalPurchaseReceipts();
    return () => { cancelled = true; };
  }, [isTenant]);

  useEffect(() => {
    let cancelled = false;

    const migrateSecurityState = async () => {
      try {
        const securedCashiers: Cashier[] = [];
        for (const cashier of cashiers) {
          securedCashiers.push(await migrateCashierPin(cashier) as Cashier);
        }

        let securedSettings = settings;
        if (isTenant) {
          securedSettings = { ...securedSettings, adminPin: '', adminPinVerifier: undefined };
        } else if (securedSettings.adminPin) {
          if (!securedSettings.adminPinVerifier) {
            const verifier = await createAdminPinVerifier(securedSettings.adminPin);
            securedSettings = { ...securedSettings, adminPin: '', adminPinVerifier: verifier };
          } else {
            securedSettings = { ...securedSettings, adminPin: '' };
          }
        }

        if (cancelled) return;
        setCashiers(securedCashiers);
        setSettings(securedSettings);
        setActiveCashierState((current) =>
          securedCashiers.find((cashier) => cashier.id === current.id) || securedCashiers[0] || current
        );
        setSecurityReady(true);
      } catch (error) {
        console.error('Échec de la migration sécurisée des PIN.', error);
        showToast(
          'Migration des PIN impossible. Les données locales ont été conservées ; rechargez l’application et réessayez.',
          'error'
        );
      }
    };

    void migrateSecurityState();
    return () => { cancelled = true; };
    // This migration intentionally runs once against the records loaded at provider startup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync state to local storage
  useEffect(() => {
    try {
      localStorage.setItem(storageKey('WORKSPACE_MODE'), workspaceMode);
    } catch (e) {
      console.warn('Storage error', e);
    }
  }, [workspaceMode]);

  useEffect(() => {
    if (!securityReady) return;
    try {
      const safeCashiers = cashiers.map(({ pin: _legacyPin, ...cashier }) => cashier);
      localStorage.setItem(storageKey('CASHIERS'), JSON.stringify(safeCashiers));
    } catch (e) {
      console.warn('Storage error', e);
    }
  }, [cashiers, securityReady]);

  useEffect(() => {
    if (!securityReady) return;
    try {
      const { pin: _legacyPin, pinVerifier: _verifier, ...safeActiveCashier } = activeCashier;
      localStorage.setItem(storageKey('ACTIVE_CASHIER'), JSON.stringify(safeActiveCashier));
    } catch (e) {
      console.warn('Storage error', e);
    }
  }, [activeCashier, securityReady]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(products));
    } catch (e) {
      console.warn('LocalStorage error saving products', e);
    }
  }, [products]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(customers));
    } catch (e) {
      console.warn('LocalStorage error saving customers', e);
    }
  }, [customers]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('SALES'), JSON.stringify(sales));
    } catch (e) {
      console.warn('LocalStorage error saving sales', e);
    }
  }, [sales]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('EXPENSES'), JSON.stringify(expenses));
    } catch (e) {
      console.warn('LocalStorage error saving expenses', e);
    }
  }, [expenses]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('SUPPLIERS'), JSON.stringify(suppliers));
    } catch (e) {
      console.warn('LocalStorage error saving suppliers', e);
    }
  }, [suppliers]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(purchaseOrders));
    } catch (e) {
      console.warn('LocalStorage error saving purchase orders', e);
    }
  }, [purchaseOrders]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('PURCHASE_RECEIPTS'), JSON.stringify(purchaseReceipts));
    } catch (e) {
      console.warn('LocalStorage error saving purchase receipts', e);
    }
  }, [purchaseReceipts]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('SUPPLIER_PAYMENTS'), JSON.stringify(supplierPayments));
    } catch (e) {
      console.warn('LocalStorage error saving supplier payments', e);
    }
  }, [supplierPayments]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('SUPPLIER_REFUNDS'), JSON.stringify(supplierRefunds));
    } catch (e) {
      console.warn('LocalStorage error saving supplier refunds', e);
    }
  }, [supplierRefunds]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(supplierLedgerEntries));
    } catch (e) {
      console.warn('LocalStorage error saving supplier ledger', e);
    }
  }, [supplierLedgerEntries]);

  useEffect(() => {
    if (!securityReady) return;
    try {
      localStorage.setItem(storageKey('SETTINGS'), JSON.stringify({ ...settings, adminPin: '' }));
    } catch (e) {
      console.warn('LocalStorage error saving settings', e);
    }
  }, [settings, securityReady]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey('CASH_SESSION'), JSON.stringify(cashSession));
    } catch (e) {
      console.warn('LocalStorage error saving cash session', e);
    }
  }, [cashSession]);

  // Mode and Security
  const setWorkspaceMode = (mode: WorkspaceMode) => {
    if (mode === 'admin' && !isAdminUnlocked) {
      // requires unlocking first
      return;
    }
    setWorkspaceModeState(mode);
  };

  const needsAdminPinSetup = !isTenant && !settings.adminPinVerifier;

  const unlockAdmin = async (pin: string): Promise<boolean> => {
    if (!/^\d{4}$/.test(pin.trim())) {
      showToast('Le PIN doit contenir exactement 4 chiffres', 'warning');
      return false;
    }

    // An administrator staff account may enter the management workspace with its own
    // personal PIN. The boutique owner PIN remains an independent recovery credential.
    const staffAdminPinValid = isEligibleStaffAdministrator(activeCashier)
      ? await verifyCashierPin(pin.trim(), activeCashier).catch(() => false)
      : false;

    let validPin = staffAdminPinValid;
    if (!validPin && isTenant && storeId && auth.currentUser) {
      validPin = await verifyStoreAdminPin(auth.currentUser, storeId, pin.trim()).catch(() => false);
    } else if (!validPin && !isTenant && settings.adminPinVerifier) {
      validPin = await verifyAdminPin(pin.trim(), settings.adminPinVerifier).catch(() => false);
    } else if (!validPin && !isTenant && !settings.adminPinVerifier) {
      // First local-mode access enrolls the PIN chosen in the keypad; no shared default exists.
      const verifier = await createAdminPinVerifier(pin.trim());
      setSettings((prev) => ({ ...prev, adminPin: '', adminPinVerifier: verifier }));
      validPin = true;
      showToast('Votre PIN administrateur personnel vient d’être configuré.', 'success');
    }

    if (validPin) {
      setIsAdminUnlocked(true);
      setWorkspaceModeState('admin');
      showToast('Espace Administration déverrouillé avec succès', 'success');
      return true;
    }
    showToast('Code PIN administrateur incorrect', 'error');
    return false;
  };

  const lockAdmin = () => {
    setIsAdminUnlocked(false);
    setWorkspaceModeState('caisse');
    showToast('Session Administrateur verrouillée. Retour à la Caisse.', 'info');
  };

  // Central guard: management mutations require an authenticated admin session.
  // UI visibility is not a security boundary; context actions enforce the same rule.
  const requireAdminAccess = (capability: ManagementCapability, operation: string): boolean => {
    if (canPerformManagementAction(isAdminUnlocked, workspaceMode, capability)) return true;
    showToast(`Accès refusé : PIN administrateur requis pour ${operation}.`, 'warning');
    return false;
  };

  // Cashiers / Staff
  const setActiveCashier = (c: Cashier) => {
    const secureCashier = cashiers.find((cashier) => cashier.id === c.id);
    if (!secureCashier || !secureCashier.active) {
      showToast('Ce compte caissier est introuvable ou désactivé.', 'warning');
      return;
    }
    if (secureCashier.id !== activeCashier.id) {
      // Never carry an administrator session over to another staff identity.
      setIsAdminUnlocked(false);
      setWorkspaceModeState('caisse');
    }
    setActiveCashierState(secureCashier);
    showToast(`Caissier actif : ${secureCashier.name}`, 'info');
  };

  const addCashier = async (cData: Omit<Cashier, 'id' | 'pinVerifier'> & { pin: string }): Promise<void> => {
    if (!requireAdminAccess('staff:manage', 'la gestion du personnel')) throw new Error('Accès administrateur requis pour gérer le personnel.');
    if (!securityReady) throw new Error('La sécurité locale est encore en cours de préparation.');
    if (!/^\d{4}$/.test(cData.pin)) {
      throw new Error('Le PIN caissier doit contenir exactement 4 chiffres.');
    }
    const { pin, ...cashierData } = cData;
    const pinVerifier = await createAdminPinVerifier(pin);
    const newCashier: Cashier = {
      ...cashierData,
      pinVerifier,
      id: 'csh-' + Date.now()
    };
    setCashiers((prev) => [...prev, newCashier]);
    showToast(`Compte caissier "${newCashier.name}" créé`, 'success');
  };

  const updateCashier = async (id: string, cData: Partial<Omit<Cashier, 'pinVerifier'>>): Promise<void> => {
    if (!requireAdminAccess('staff:manage', 'la gestion du personnel')) return;
    if (!securityReady) throw new Error('La sécurité locale est encore en cours de préparation.');
    const { pin, ...cashierFields } = cData;
    const secureFields: Partial<Cashier> = { ...cashierFields };
    if (typeof pin === 'string' && pin.trim()) {
      if (!/^\d{4}$/.test(pin.trim())) {
        throw new Error('Le PIN caissier doit contenir exactement 4 chiffres.');
      }
      secureFields.pinVerifier = await createAdminPinVerifier(pin.trim());
    }

    const existingCashier = cashiers.find((cashier) => cashier.id === id);
    if (!existingCashier) throw new Error('Compte caissier introuvable.');

    const demotingLastAdmin = cashierFields.role === 'caissier'
      && isLastActiveAdministrator(cashiers, id);
    if (demotingLastAdmin) {
      throw new Error('Impossible de retirer le rôle du dernier administrateur actif.');
    }

    setCashiers((prev) => prev.map((cashier) =>
      cashier.id === id ? { ...cashier, ...secureFields } : cashier
    ));
    if (activeCashier.id === id) {
      setActiveCashierState((prev) => ({ ...prev, ...secureFields }));
      if (existingCashier.role === 'admin' && cashierFields.role === 'caissier') {
        setIsAdminUnlocked(false);
        setWorkspaceModeState('caisse');
      }
    }
    showToast('Fiche caissier mise à jour', 'info');
  };

  const deleteCashier = (id: string) => {
    if (!requireAdminAccess('staff:manage', 'la gestion du personnel')) return;
    if (cashiers.length <= 1) {
      showToast('Impossible de supprimer le dernier utilisateur', 'warning');
      return;
    }
    const target = cashiers.find((cashier) => cashier.id === id);
    if (!target) return;
    if (isLastActiveAdministrator(cashiers, id)) {
      showToast('Impossible de supprimer le dernier administrateur actif.', 'warning');
      return;
    }

    const remaining = cashiers.filter((cashier) => cashier.id !== id);
    setCashiers(remaining);
    if (activeCashier.id === id) {
      setActiveCashierState(remaining[0]);
      setIsAdminUnlocked(false);
      setWorkspaceModeState('caisse');
    }
    showToast('Caissier supprimé', 'info');
  };

  // Product Actions
  const addProduct = (prodData: Omit<Product, 'id' | 'createdAt'>) => {
    if (!requireAdminAccess('catalog:manage', 'la gestion des articles')) return;
    const newProduct: Product = {
      ...prodData,
      id: 'prod-' + Date.now(),
      createdAt: new Date().toISOString()
    };
    setProducts((prev) => [newProduct, ...prev]);
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogCreateMutation(storeId, 'products', newProduct))
        .then(() => requestSyncNow())
        .catch(() => showToast('Article enregistré localement ; synchronisation distante en attente de mise en file.', 'warning'));
    }
    showToast(`Article "${newProduct.name}" ajouté avec succès`, 'success');
  };

  const updateProduct = (id: string, updatedFields: Partial<Product>) => {
    if (!requireAdminAccess('catalog:manage', 'la modification des articles')) return;
    const current = products.find((product) => product.id === id);
    if (!current) return;
    const expectedRevision = current.revision ?? 0;
    const updatedProduct: Product = {
      ...current,
      ...updatedFields,
      id: current.id,
      createdAt: current.createdAt,
      revision: expectedRevision + 1
    };
    setProducts((prev) => prev.map((product) => product.id === id ? updatedProduct : product));
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === id
          ? { ...item, product: updatedProduct }
          : item
      )
    );
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogUpdateMutation(
        storeId, 'products', updatedProduct, expectedRevision, current
      )).then(() => requestSyncNow()).catch(() => showToast(
        'Modification conservée localement ; synchronisation en attente de mise en file.',
        'warning'
      ));
    }
    showToast('Fiche article mise à jour', 'info');
  };

  const deleteProduct = (id: string) => {
    if (!requireAdminAccess('catalog:manage', 'la suppression des articles')) return;
    const prod = products.find((p) => p.id === id);
    setProducts((prev) => prev.filter((p) => p.id !== id));
    removeFromCart(id);
    showToast(`Article "${prod?.name || id}" supprimé`, 'info');
  };

  const completeStocktake = async (counts: StocktakeCountLine[], reason: string): Promise<void> => {
    if (!requireAdminAccess('inventory:adjust', 'la validation de l’inventaire physique')) return;
    const createdAt = new Date().toISOString();
    const operationId = 'stocktake:' + (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    if (!isTenant || !storeId) {
      try {
        const mutation = buildStocktakeMutation({
          storeId: 'local-workspace', actorUid: activeCashier.id, products, counts,
          reason, createdAt, operationId
        });
        const after = mutation.payload?.productsAfter as Record<string, Product>;
        const history = mergeStocktakeOperations(stocktakeHistory, [mutation.payload as unknown as StocktakeHistoryOperation]);
        localStorage.setItem(storageKey('STOCKTAKE_HISTORY'), JSON.stringify(history));
        setStocktakeHistory(history);
        setProducts(previous => previous.map(product => after[product.id] || product));
        setCart(previous => previous.map(item => after[item.product.id]
          ? { ...item, product: after[item.product.id] }
          : item));
        showToast(`Inventaire validé : ${mutation.payload?.changedProductCount} référence(s) corrigée(s).`, 'success');
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Inventaire physique invalide.', 'warning');
      }
      return;
    }

    const actorUid = auth.currentUser?.uid;
    if (!actorUid) {
      showToast('Session utilisateur absente : inventaire annulé.', 'error');
      return;
    }
    try {
      const mutation = buildStocktakeMutation({
        storeId, actorUid, products, counts, reason, createdAt, operationId
      });
      // Store the complete batch durably before changing any local stock snapshot.
      await syncOutbox.enqueue(mutation);
      const history = mergeStocktakeOperations(stocktakeHistory, [mutation.payload as unknown as StocktakeHistoryOperation]);
      localStorage.setItem(storageKey('STOCKTAKE_HISTORY'), JSON.stringify(history));
      setStocktakeHistory(history);
      const after = mutation.payload?.productsAfter as Record<string, Product>;
      setProducts(previous => previous.map(product => after[product.id] || product));
      setCart(previous => previous.map(item => after[item.product.id]
        ? { ...item, product: after[item.product.id] }
        : item));
      requestSyncNow();
      showToast(`Inventaire validé : ${mutation.payload?.changedProductCount} référence(s) corrigée(s).`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Inventaire physique non validé.', 'warning');
    }
  };

  const adjustStock = async (id: string, delta: number, reason?: string): Promise<void> => {
    if (!requireAdminAccess('inventory:adjust', 'l’ajustement du stock')) return;
    const productBefore = products.find(product => product.id === id);
    if (!productBefore) {
      showToast('Article introuvable : ajustement annulé.', 'warning');
      return;
    }
    if (!Number.isSafeInteger(delta) || delta === 0 || productBefore.stockQuantity + delta < 0) {
      showToast('Variation invalide : le stock doit rester un entier positif ou nul.', 'warning');
      return;
    }
    if (!isTenant || !storeId) {
      const localAfter: Product = {
        ...productBefore, stockQuantity: productBefore.stockQuantity + delta,
        revision: (productBefore.revision ?? 0) + 1
      };
      setProducts(prev => prev.map(product => product.id === id ? localAfter : product));
      setCart(prev => prev.map(item => item.product.id === id ? { ...item, product: localAfter } : item));
      showToast(`Stock local ajusté pour ${productBefore.name}: ${delta > 0 ? '+' : ''}${delta}`, 'success');
      return;
    }
    const actorUid = auth.currentUser?.uid;
    if (!actorUid) {
      showToast('Session utilisateur absente : ajustement annulé.', 'error');
      return;
    }
    const createdAt = new Date().toISOString();
    const operationId = `stock-adjustment:${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    let mutation;
    try {
      mutation = buildStockAdjustmentMutation({
        storeId: storeId || '', actorUid, productBefore, delta,
        reason: reason?.trim() || 'Ajustement manuel', createdAt, operationId
      });
      // The durable outbox is written before changing the local product snapshot.
      if (isTenant && storeId) await syncOutbox.enqueue(mutation);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Ajustement de stock invalide.', 'warning');
      return;
    }
    const productAfter = mutation.payload?.productAfter as Product;
    setProducts(prev => prev.map(product => product.id === id ? productAfter : product));
    setCart(prev => prev.map(item => item.product.id === id ? { ...item, product: productAfter } : item));
    if (isTenant && storeId) requestSyncNow();
    showToast(
      `Stock ajusté pour ${productBefore.name}: ${delta > 0 ? '+' : ''}${delta} (${reason?.trim() || 'Ajustement manuel'})`,
      'success'
    );
  };

  // Supplier directory
  const addSupplier = (supplierData: Omit<Supplier, 'id' | 'createdAt' | 'updatedAt'>): Supplier | null => {
    if (!requireAdminAccess('suppliers:manage', 'la gestion des fournisseurs')) return null;
    const cleanName = supplierData.name.trim();
    if (!cleanName) {
      showToast('Le nom du fournisseur est obligatoire.', 'warning');
      return null;
    }
    if (suppliers.some((supplier) => supplier.name.trim().toLocaleLowerCase() === cleanName.toLocaleLowerCase())) {
      showToast('Un fournisseur portant ce nom existe déjà.', 'warning');
      return null;
    }
    const now = new Date().toISOString();
    const id = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `sup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const newSupplier: Supplier = {
      ...supplierData,
      id,
      revision: 0,
      name: cleanName,
      phone: supplierData.phone.trim(),
      email: supplierData.email?.trim() || undefined,
      address: supplierData.address?.trim() || undefined,
      contactPerson: supplierData.contactPerson?.trim() || undefined,
      taxOrBusinessId: supplierData.taxOrBusinessId?.trim() || undefined,
      notes: supplierData.notes?.trim() || undefined,
      createdAt: now,
      updatedAt: now
    };
    setSuppliers((prev) => [newSupplier, ...prev]);
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogCreateMutation(storeId, 'suppliers', newSupplier))
        .then(() => requestSyncNow())
        .catch(() => showToast('Fournisseur enregistré localement ; synchronisation distante en attente de mise en file.', 'warning'));
    }
    showToast(`Fournisseur « ${newSupplier.name} » ajouté.`, 'success');
    return newSupplier;
  };

  const updateSupplier = (id: string, fields: Partial<Supplier>) => {
    if (!requireAdminAccess('suppliers:manage', 'la modification des fournisseurs')) return;
    const current = suppliers.find((supplier) => supplier.id === id);
    if (!current) {
      showToast('Fournisseur introuvable.', 'error');
      return;
    }
    const nextName = fields.name?.trim();
    if (nextName && suppliers.some((supplier) => supplier.id !== id && supplier.name.trim().toLocaleLowerCase() === nextName.toLocaleLowerCase())) {
      showToast('Un autre fournisseur porte déjà ce nom.', 'warning');
      return;
    }
    const expectedRevision = current.revision ?? 0;
    const updatedSupplier: Supplier = {
      ...current,
      ...fields,
      name: nextName || current.name,
      phone: fields.phone !== undefined ? fields.phone.trim() : current.phone,
      email: fields.email !== undefined ? fields.email.trim() || undefined : current.email,
      address: fields.address !== undefined ? fields.address.trim() || undefined : current.address,
      contactPerson: fields.contactPerson !== undefined ? fields.contactPerson.trim() || undefined : current.contactPerson,
      taxOrBusinessId: fields.taxOrBusinessId !== undefined ? fields.taxOrBusinessId.trim() || undefined : current.taxOrBusinessId,
      notes: fields.notes !== undefined ? fields.notes.trim() || undefined : current.notes,
      id: current.id,
      createdAt: current.createdAt,
      revision: expectedRevision + 1,
      updatedAt: new Date().toISOString()
    };
    setSuppliers((prev) => prev.map((supplier) => supplier.id === id ? updatedSupplier : supplier));
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogUpdateMutation(
        storeId, 'suppliers', updatedSupplier, expectedRevision, current
      )).then(() => requestSyncNow()).catch(() => showToast(
        'Modification du fournisseur conservée localement ; synchronisation en attente de mise en file.',
        'warning'
      ));
    }
    showToast('Fiche fournisseur mise à jour.', 'success');
  };

  const archiveSupplier = (id: string) => {
    if (!requireAdminAccess('suppliers:manage', 'l’archivage des fournisseurs')) return;
    const supplier = suppliers.find((item) => item.id === id);
    if (!supplier) return;
    // Archive through the same revision-aware path as every supplier update.
    updateSupplier(id, { active: false });
  };

  const createPurchaseOrder = (input: {
    supplierId: string;
    lines: PurchaseOrderLineInput[];
    currency: 'FC' | 'USD';
    exchangeRateUsed: number;
    expectedDate?: string;
    notes?: string;
  }): PurchaseOrder | null => {
    if (!requireAdminAccess('suppliers:manage', 'la création d’une commande fournisseur')) return null;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return null;
    }
    const supplier = suppliers.find((item) => item.id === input.supplierId && item.active);
    if (!supplier) {
      showToast('Sélectionnez un fournisseur actif.', 'warning');
      return null;
    }
    const randomId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      const now = new Date().toISOString();
      const order = planPurchaseOrder({
        ...input,
        supplier,
        products,
        orderId: `PO-${randomId()}`,
        orderDate: now,
        createdAt: now,
        createdBy: activeCashier.id
      });
      const nextOrders = [order, ...purchaseOrders];
      localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(nextOrders));
      setPurchaseOrders(nextOrders);
      showToast(`Commande ${order.id} créée : ${order.total.toLocaleString('fr-FR')} ${order.currency}.`, 'success');
      if (isTenant && storeId) {
        const actorUid = auth.currentUser?.uid;
        if (!actorUid) showToast('Commande conservée localement ; connexion cloud absente.', 'warning');
        else void syncOutbox.enqueue(buildPurchaseOrderSyncMutation({ storeId, actorUid, order }))
          .then(() => requestSyncNow())
          .catch((error) => {
            console.warn('Purchase order sync enqueue deferred.', error);
            showToast('Commande conservée localement ; synchronisation distante en attente.', 'warning');
          });
      }
      return order;
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Impossible de créer la commande fournisseur.', 'error');
      return null;
    }
  };

  const recordSupplierPayment = async (input: {
    supplierId: string;
    amount: number;
    currency: TransactionCurrency;
    paymentMethod: SupplierPaymentMethod;
    allocations: SupplierTransactionAllocation[];
    reference?: string;
    notes?: string;
  }): Promise<SupplierPayment | null> => {
    if (!requireAdminAccess('suppliers:manage', 'l’enregistrement d’un paiement fournisseur')) return null;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return null;
    }
    const supplier = suppliers.find(item => item.id === input.supplierId && item.active);
    if (!supplier) {
      showToast('Fournisseur actif introuvable.', 'warning');
      return null;
    }
    const outstandingByOrder = Object.fromEntries(
      purchaseOrders.filter(order => order.supplierId === supplier.id).map(order => [
        order.id,
        Math.max(0, supplierLedgerEntries
          .filter(entry => entry.supplierId === supplier.id && entry.purchaseOrderId === order.id)
          .reduce((sum, entry) => sum + entry.balanceDeltaFC, 0))
      ])
    );
    const randomId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    let journalCommitted = false;
    try {
      const paymentId = `SP-${randomId()}`;
      const plan = planSupplierPayment({
        ...input,
        supplier,
        outstandingByOrder,
        paymentId,
        date: new Date().toISOString(),
        exchangeRateUsed: exchangeRateUSD,
        createdBy: activeCashier.id
      });
      const nextPayments = [plan.payment, ...supplierPayments];
      const nextLedger = [...supplierLedgerEntries, ...plan.ledgerEntries];
      const journalStoreId = storeId || 'local-workspace';
      await supplierFinancialJournal.commit({
        idempotencyKey: plan.payment.id,
        storeId: journalStoreId,
        operation: 'payment',
        createdAt: plan.payment.date,
        transaction: plan.payment as unknown as Record<string, unknown>,
        ledgerEntries: plan.ledgerEntries as unknown as Record<string, unknown>[]
      });
      journalCommitted = true;
      localStorage.setItem(storageKey('SUPPLIER_PAYMENTS'), JSON.stringify(nextPayments));
      localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
      setSupplierPayments(nextPayments);
      setSupplierLedgerEntries(nextLedger);
      if (isTenant && storeId) {
        const syncActorUid = auth.currentUser?.uid;
        if (!syncActorUid) throw new Error('Session Firebase absente pendant la synchronisation du paiement fournisseur.');
        await syncOutbox.enqueue(buildSupplierFinancialSyncMutation({
          storeId, actorUid: syncActorUid, operation: 'payment',
          transaction: plan.payment, ledgerEntries: plan.ledgerEntries
        }));
        requestSyncNow();
      }
      try { await supplierFinancialJournal.complete(journalStoreId, plan.payment.id); }
      catch (journalError) {
        console.warn('Supplier payment recovery record will be cleared on next startup.', journalError);
        showToast('Paiement enregistré. Le nettoyage du journal sera repris au prochain démarrage.', 'warning');
      }
      showToast(`Paiement fournisseur enregistré : ${formatMoneyFC(plan.amountFC)}.`, 'success');
      if (plan.unallocatedCreditFC > 0) {
        showToast(`Avance non affectée : ${formatMoneyFC(plan.unallocatedCreditFC)}.`, 'info');
      }
      if (isTenant) {
        showToast('Paiement mis en file pour synchronisation sécurisée avec la boutique.', 'warning');
      }
      return plan.payment;
    } catch (error) {
      if (journalCommitted) {
        setSaleRecoveryReady(false);
        showToast('Écriture fournisseur interrompue après journalisation. Rechargez l’application pour restaurer les données avant toute nouvelle opération.', 'error');
      } else {
        showToast(error instanceof Error ? error.message : 'Impossible d’enregistrer le paiement fournisseur.', 'error');
      }
      return null;
    }
  };

  const recordSupplierRefund = async (input: {
    supplierId: string;
    amount: number;
    currency: TransactionCurrency;
    paymentMethod: SupplierPaymentMethod;
    allocations: SupplierTransactionAllocation[];
    relatedPaymentId?: string;
    reference?: string;
    reason?: string;
    notes?: string;
  }): Promise<SupplierRefund | null> => {
    if (!requireAdminAccess('suppliers:manage', 'l’enregistrement d’un remboursement fournisseur')) return null;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return null;
    }
    const supplier = suppliers.find(item => item.id === input.supplierId && item.active);
    if (!supplier) {
      showToast('Fournisseur actif introuvable.', 'warning');
      return null;
    }
    const outstandingByOrder = Object.fromEntries(
      purchaseOrders.filter(order => order.supplierId === supplier.id).map(order => [
        order.id,
        Math.max(0, supplierLedgerEntries
          .filter(entry => entry.supplierId === supplier.id && entry.purchaseOrderId === order.id)
          .reduce((sum, entry) => sum + entry.balanceDeltaFC, 0))
      ])
    );
    const randomId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    let journalCommitted = false;
    try {
      const refundId = `SR-${randomId()}`;
      const plan = planSupplierRefund({
        ...input,
        supplier,
        outstandingByOrder,
        refundId,
        date: new Date().toISOString(),
        exchangeRateUsed: exchangeRateUSD,
        receivedBy: activeCashier.id
      });
      const nextRefunds = [plan.refund, ...supplierRefunds];
      const nextLedger = [...supplierLedgerEntries, ...plan.ledgerEntries];
      const journalStoreId = storeId || 'local-workspace';
      await supplierFinancialJournal.commit({
        idempotencyKey: plan.refund.id,
        storeId: journalStoreId,
        operation: 'refund',
        createdAt: plan.refund.date,
        transaction: plan.refund as unknown as Record<string, unknown>,
        ledgerEntries: plan.ledgerEntries as unknown as Record<string, unknown>[]
      });
      journalCommitted = true;
      localStorage.setItem(storageKey('SUPPLIER_REFUNDS'), JSON.stringify(nextRefunds));
      localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
      setSupplierRefunds(nextRefunds);
      setSupplierLedgerEntries(nextLedger);
      if (isTenant && storeId) {
        const syncActorUid = auth.currentUser?.uid;
        if (!syncActorUid) throw new Error('Session Firebase absente pendant la synchronisation du remboursement fournisseur.');
        await syncOutbox.enqueue(buildSupplierFinancialSyncMutation({
          storeId, actorUid: syncActorUid, operation: 'refund',
          transaction: plan.refund, ledgerEntries: plan.ledgerEntries
        }));
        requestSyncNow();
      }
      try { await supplierFinancialJournal.complete(journalStoreId, plan.refund.id); }
      catch (journalError) {
        console.warn('Supplier refund recovery record will be cleared on next startup.', journalError);
        showToast('Remboursement enregistré. Le nettoyage du journal sera repris au prochain démarrage.', 'warning');
      }
      showToast(`Remboursement fournisseur enregistré : ${formatMoneyFC(plan.amountFC)}.`, 'success');
      if (isTenant) {
        showToast('Remboursement mis en file pour synchronisation sécurisée avec la boutique.', 'warning');
      }
      return plan.refund;
    } catch (error) {
      if (journalCommitted) {
        setSaleRecoveryReady(false);
        showToast('Écriture fournisseur interrompue après journalisation. Rechargez l’application pour restaurer les données avant toute nouvelle opération.', 'error');
      } else {
        showToast(error instanceof Error ? error.message : 'Impossible d’enregistrer le remboursement fournisseur.', 'error');
      }
      return null;
    }
  };

  /**
   * Applies a supplier delivery as one recoverable local aggregate.
   * The journal is durable before local collections are changed.
   * Remote atomic commit is intentionally handled by a separate cloud transaction.
   */
  const receivePurchaseOrder = async ({
    orderId,
    quantities,
    notes
  }: {
    orderId: string;
    quantities: Record<string, number>;
    notes?: string;
  }): Promise<PurchaseReceipt | null> => {
    if (!requireAdminAccess('suppliers:manage', 'la réception des marchandises')) return null;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return null;
    }
    const order = purchaseOrders.find((item) => item.id === orderId);
    if (!order) {
      showToast('Commande fournisseur introuvable.', 'error');
      return null;
    }
    const randomId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const receiptId = `receipt-${randomId()}`;
    const idempotencyKey = `purchase-receipt:${order.id}:${randomId()}`;
    try {
      const plan = planPurchaseReceipt({
        order,
        products,
        quantities,
        receiptId,
        idempotencyKey,
        receivedAt: new Date().toISOString(),
        receivedBy: activeCashier.id,
        notes
      });
      const nextOrders = purchaseOrders.map((item) => item.id === order.id ? plan.order : item);
      const nextReceipts = [...purchaseReceipts, plan.receipt];
      const nextLedger = [...supplierLedgerEntries, plan.ledgerEntry];
      const journalStoreId = storeId || 'local-workspace';
      await purchaseReceiptJournal.commit({
        idempotencyKey,
        storeId: journalStoreId,
        createdAt: plan.receipt.receivedAt,
        receipt: plan.receipt as unknown as Record<string, unknown>,
        order: plan.order as unknown as Record<string, unknown>,
        products: plan.products as unknown as unknown[],
        productsBefore: products.filter(product => plan.receipt.items.some(item => item.productId === product.id)) as unknown as unknown[],
        ledgerEntry: plan.ledgerEntry as unknown as Record<string, unknown>
      });

      // Keep the recovery record until all affected local snapshots have been written.
      localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(plan.products));
      localStorage.setItem(storageKey('PURCHASE_ORDERS'), JSON.stringify(nextOrders));
      localStorage.setItem(storageKey('PURCHASE_RECEIPTS'), JSON.stringify(nextReceipts));
      localStorage.setItem(storageKey('SUPPLIER_LEDGER'), JSON.stringify(nextLedger));
      setProducts(plan.products);
      setPurchaseOrders(nextOrders);
      setPurchaseReceipts(nextReceipts);
      setSupplierLedgerEntries(nextLedger);
      if (isTenant && storeId && auth.currentUser?.uid) {
        try {
          await syncOutbox.enqueue(buildPurchaseReceiptSyncMutation({
            storeId, actorUid: auth.currentUser.uid,
            receipt: plan.receipt, order: plan.order,
            products: plan.products,
            productsBefore: products.filter(product => plan.receipt.items.some(item => item.productId === product.id)),
            ledgerEntry: plan.ledgerEntry
          }));
          requestSyncNow();
          await purchaseReceiptJournal.complete(journalStoreId, idempotencyKey);
        } catch (syncError) {
          console.warn('Purchase receipt cloud enqueue deferred; recovery journal retained.', syncError);
          showToast('Réception enregistrée localement. Sa synchronisation sera reprise automatiquement.', 'warning');
        }
      } else {
        await purchaseReceiptJournal.complete(journalStoreId, idempotencyKey);
      }
      showToast(
        `Réception enregistrée : ${plan.receipt.items.reduce((sum, item) => sum + item.quantityReceived, 0)} unité(s). Dette fournisseur : ${formatMoneyFC(plan.totalFC)}.`,
        'success'
      );
      if (isTenant) {
        showToast('Réception enregistrée sur cet appareil. La validation atomique dans le cloud reste à effectuer.', 'warning');
      }
      return plan.receipt;
    } catch (error) {
      console.error('Purchase receipt commit failed', error);
      showToast(
        error instanceof Error ? error.message : 'Impossible d’enregistrer la réception.',
        'error'
      );
      return null;
    }
  };

  // Cart Actions
  const addToCart = (product: Product, quantity = 1) => {
    if (product.stockQuantity <= 0) {
      showToast(`Attention : "${product.name}" est en rupture de stock !`, 'warning');
    }

    setCart((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.product.id === product.id
            ? { ...item, quantity: item.quantity + quantity }
            : item
        );
      }
      return [...prev, { product, quantity, discountPercentage: 0 }];
    });
  };

  const updateCartQuantity = (productId: string, quantity: number) => {
    if (quantity <= 0) {
      removeFromCart(productId);
      return;
    }
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId ? { ...item, quantity } : item
      )
    );
  };

  const removeFromCart = (productId: string) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const clearCart = () => {
    setCart([]);
    setCartGlobalDiscountState(0);
    setSelectedCustomer(null);
  };

  const setCartItemDiscount = (productId: string, discountPercentage: number) => {
    if (!requireAdminAccess('sales:discount', 'l’application d’une remise')) return;
    setCart((prev) =>
      prev.map((item) =>
        item.product.id === productId
          ? { ...item, discountPercentage: Math.max(0, Math.min(100, discountPercentage)) }
          : item
      )
    );
  };

  const setCartGlobalDiscount = (discount: number) => {
    if (!requireAdminAccess('sales:discount', 'l’application d’une remise globale')) return;
    setCartGlobalDiscountState(Math.max(0, Math.min(100, discount)));
  };

  // Customers
  const addCustomer = (custData: Omit<Customer, 'id' | 'totalSpent' | 'ordersCount' | 'loyaltyPoints' | 'debtBalance' | 'createdAt'>) => {
    const newCust: Customer = {
      ...custData,
      id: 'cust-' + Date.now(),
      totalSpent: 0,
      ordersCount: 0,
      loyaltyPoints: 0,
      debtBalance: 0,
      createdAt: new Date().toISOString()
    };
    setCustomers((prev) => [newCust, ...prev]);
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogCreateMutation(storeId, 'customers', newCust))
        .then(() => requestSyncNow())
        .catch(() => showToast('Client enregistré localement ; synchronisation distante en attente de mise en file.', 'warning'));
    }
    showToast(`Client "${newCust.name}" enregistré`, 'success');
    return newCust;
  };

  const updateCustomer = (id: string, updatedFields: Partial<Customer>) => {
    if (!requireAdminAccess('customers:manage', 'la modification des fiches clients')) return;
    const current = customers.find((customer) => customer.id === id);
    if (!current) return;
    const expectedRevision = current.revision ?? 0;
    const updatedCustomer: Customer = {
      ...current,
      ...updatedFields,
      id: current.id,
      createdAt: current.createdAt,
      revision: expectedRevision + 1
    };
    setCustomers((prev) => prev.map((customer) => customer.id === id ? updatedCustomer : customer));
    if (selectedCustomer?.id === id) setSelectedCustomer(updatedCustomer);
    if (isTenant && storeId) {
      void syncOutbox.enqueue(buildCatalogUpdateMutation(
        storeId, 'customers', updatedCustomer, expectedRevision, current
      )).then(() => requestSyncNow()).catch(() => showToast(
        'Modification conservée localement ; synchronisation en attente de mise en file.',
        'warning'
      ));
    }
    showToast('Fiche client mise à jour', 'info');
  };

  const settleCustomerDebt = async (customerId: string, amount: number): Promise<void> => {
    if (!requireAdminAccess('customer-debt:settle', 'l’enregistrement des règlements de dette')) return;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return;
    }
    const customerBefore = customers.find(customer => customer.id === customerId);
    if (!customerBefore) {
      showToast('Client introuvable pour ce règlement.', 'warning');
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0 || amount > customerBefore.debtBalance) {
      showToast('Le montant doit être positif et ne peut pas dépasser la dette restante.', 'warning');
      return;
    }
    const date = new Date().toISOString();
    const customerAfter: Customer = {
      ...customerBefore,
      debtBalance: customerBefore.debtBalance - amount,
      revision: (customerBefore.revision ?? 0) + 1
    };
    try {
      if (isTenant) {
        const actorUid = auth.currentUser?.uid;
        if (!storeId || !actorUid) throw new Error('Session boutique invalide : règlement non enregistré.');
        const settlementId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'debt-' + Date.now() + '-' + Math.random().toString(36).slice(2);
        const mutation = buildCustomerDebtSyncMutation({
          storeId, actorUid, settlementId, amount, date,
          cashierName: activeCashier?.name || settings.cashierName,
          customerBefore, customerAfter
        });
        // The outbox is durable before the local balance is changed.
        await syncOutbox.enqueue(mutation);
      }
      const nextCustomers = customers.map(customer =>
        customer.id === customerId ? customerAfter : customer
      );
      try {
        localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(nextCustomers));
      } catch (storageError) {
        console.warn('Customer debt settlement persisted in memory/outbox; localStorage write deferred.', storageError);
      }
      setCustomers(nextCustomers);
      if (selectedCustomer?.id === customerId) setSelectedCustomer(customerAfter);
      if (isTenant) requestSyncNow();
      showToast('Règlement de dette de ' + formatMoney(amount) + ' enregistré avec succès', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Impossible de sécuriser le règlement client.', 'error');
    }
  };

  // Currency & Exchange Rate Helpers
  const exchangeRateUSD = settings.exchangeRateUSD || 2850;

  const updateExchangeRate = (rate: number) => {
    if (!requireAdminAccess('settings:manage', 'la modification du taux de change')) return;
    const validRate = Math.max(1, Math.round(rate));
    updateSettings({ exchangeRateUSD: validRate });
    showToast(`Taux du jour actualisé : 1 $ = ${validRate.toLocaleString('fr-FR')} FC`, 'success');
  };

  const convertFCToUSD = (amountFC: number): number => {
    const rate = settings.exchangeRateUSD || 2850;
    return Math.round((amountFC / rate) * 100) / 100;
  };

  const convertUSDToFC = (amountUSD: number): number => {
    const rate = settings.exchangeRateUSD || 2850;
    return Math.round(amountUSD * rate);
  };

  const formatMoneyFC = (amountFC: number): string => {
    const formatted = new Intl.NumberFormat('fr-FR', {
      maximumFractionDigits: 0
    }).format(Math.round(amountFC));
    return `${formatted} FC`;
  };

  const formatMoneyUSD = (amountUSD: number): string => {
    const formatted = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(amountUSD);
    return `${formatted} $`;
  };

  // Sales
  const completeSale = async ({
    paymentMethod,
    paidInCurrency = 'FC',
    exchangeRateUsed = settings.exchangeRateUSD || 2850,
    amountReceived,
    changeGiven: manualChangeGiven,
    changeCurrency = 'FC',
    notes
  }: {
    paymentMethod: PaymentMethod;
    paidInCurrency?: 'FC' | 'USD';
    exchangeRateUsed?: number;
    amountReceived: number;
    changeGiven?: number;
    changeCurrency?: 'FC' | 'USD';
    notes?: string;
  }): Promise<Sale | null> => {
    if (!saleRecoveryReady) {
      showToast('Restauration des ventes en cours ou requise. Réessayez après sa résolution.', 'warning');
      return null;
    }

    if (cart.length === 0) {
      showToast('Le panier est vide', 'warning');
      return null;
    }

    if (paymentMethod === 'credit' && !selectedCustomer) {
      showToast('Une vente à crédit doit obligatoirement être associée à un client enregistré.', 'warning');
      return null;
    }

    let rawSubtotal = 0;
    const saleItems = cart.map((item) => {
      const unitPrice = item.customPrice ?? item.product.salePrice;
      const itemSubtotal = unitPrice * item.quantity;
      const discount = (itemSubtotal * (item.discountPercentage || 0)) / 100;
      const lineTotal = itemSubtotal - discount;
      rawSubtotal += lineTotal;

      return {
        productId: item.product.id,
        productName: item.product.name,
        sku: item.product.sku,
        quantity: item.quantity,
        purchasePrice: item.product.purchasePrice,
        unitPrice,
        discountPercentage: item.discountPercentage || 0,
        total: lineTotal
      };
    });

    const globalDiscountAmount = (rawSubtotal * cartGlobalDiscount) / 100;
    const finalSubtotal = rawSubtotal - globalDiscountAmount;
    
    let taxTotal = 0;
    if (settings.taxEnabled && settings.taxRate > 0) {
      taxTotal = (finalSubtotal * settings.taxRate) / (100 + settings.taxRate);
    }

    const totalToPayFC = finalSubtotal;
    let finalChangeGiven = 0;

    if (paymentMethod === 'especes') {
      if (manualChangeGiven !== undefined) {
        finalChangeGiven = manualChangeGiven;
      } else {
        // Calculate based on currency
        if (paidInCurrency === 'USD') {
          const totalUSD = totalToPayFC / exchangeRateUsed;
          const changeUSD = Math.max(0, amountReceived - totalUSD);
          finalChangeGiven = changeCurrency === 'USD' ? Math.round(changeUSD * 100) / 100 : Math.round(changeUSD * exchangeRateUsed);
        } else {
          const changeFC = Math.max(0, amountReceived - totalToPayFC);
          finalChangeGiven = changeCurrency === 'USD' ? Math.round((changeFC / exchangeRateUsed) * 100) / 100 : changeFC;
        }
      }
    }

    const nextSeq = sales.length + 42;
    const padded = String(nextSeq).padStart(4, '0');
    const saleId = `VTE-${new Date().getFullYear()}-${padded}`;
    // Keep the receipt number unchanged; this separate ID is for future sync deduplication.
    const syncId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `sale-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

    const newSale: Sale = {
      id: saleId,
      syncId,
      date: new Date().toISOString(),
      cashierName: activeCashier?.name || settings.cashierName,
      customerId: selectedCustomer?.id,
      customerName: selectedCustomer?.name || 'Client Comptoir',
      items: saleItems,
      subtotal: rawSubtotal,
      discountTotal: globalDiscountAmount + cart.reduce((acc, it) => acc + (it.product.salePrice * it.quantity * (it.discountPercentage || 0)) / 100, 0),
      taxTotal: Math.round(taxTotal * 100) / 100,
      total: Math.round(totalToPayFC),
      paymentMethod,
      paidInCurrency,
      exchangeRateUsed,
      amountReceived: paymentMethod === 'credit' ? 0 : amountReceived,
      changeGiven: finalChangeGiven,
      changeCurrency,
      status: 'complete',
      notes
    };

    const nextProducts = products.map((product) => {
      const itemSold = cart.find((item) => item.product.id === product.id);
      return itemSold
        ? { ...product, stockQuantity: Math.max(0, product.stockQuantity - itemSold.quantity), revision: (product.revision ?? 0) + 1, lastStockOperationId: syncId }
        : product;
    });
    const nextCustomers = selectedCustomer
      ? customers.map((customer) => {
          if (customer.id !== selectedCustomer.id) return customer;
          const pointsEarned = Math.floor(newSale.total / 5);
          const addedDebt = paymentMethod === 'credit' ? newSale.total : 0;
          return {
            ...customer,
            totalSpent: customer.totalSpent + newSale.total,
            ordersCount: customer.ordersCount + 1,
            loyaltyPoints: customer.loyaltyPoints + pointsEarned,
            debtBalance: customer.debtBalance + addedDebt,
            revision: (customer.revision ?? 0) + 1
          };
        })
      : customers;
    const nextSales = [newSale, ...sales];

    if (isTenant) {
      const actorUid = auth.currentUser?.uid;
      if (!storeId || !actorUid) {
        showToast('Session boutique invalide : vente non enregistrée. Reconnectez-vous.', 'error');
        return null;
      }
      try {
        const customerBefore = selectedCustomer
          ? customers.find(customer => customer.id === selectedCustomer.id)
          : undefined;
        const customerAfter = selectedCustomer
          ? nextCustomers.find(customer => customer.id === selectedCustomer.id)
          : undefined;
        if (selectedCustomer && (!customerBefore || !customerAfter)) {
          throw new Error('La fiche client sélectionnée est introuvable dans les données locales.');
        }
        const mutation = buildSaleOperationMutation({
          storeId, actorUid, sale: newSale, customerBefore, customerAfter,
          productsBefore: products.filter(product => cart.some(item => item.product.id === product.id)),
          productsAfter: nextProducts.filter(product => cart.some(item => item.product.id === product.id))
        });
        const mutations = [mutation];
        await syncOutbox.commitSale(mutations, {
          syncId,
          storeId,
          createdAt: newSale.date,
          sale: newSale as unknown as Record<string, unknown>,
          products: nextProducts,
          customers: nextCustomers,
          sales: nextSales
        });
        localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(nextProducts));
        localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(nextCustomers));
        localStorage.setItem(storageKey('SALES'), JSON.stringify(nextSales));
        // Cleanup is best-effort: a leftover journal is safe to replay on next startup.
        await syncOutbox.completeSaleCommit(storeId, syncId).catch((cleanupError) => {
          console.warn('Sale journal cleanup deferred to next recovery', cleanupError);
        });
      } catch (error) {
        console.error('Sale durable commit failed', error);
        showToast('Impossible de sécuriser la vente localement. Le panier est conservé.', 'error');
        return null;
      }
    }

    setProducts(nextProducts);
    setCustomers(nextCustomers);
    setSales(nextSales);
    setLastCompletedSale(newSale);
    clearCart();

    showToast(`Vente ${saleId} enregistrée (${formatMoney(newSale.total)})`, 'success');
    return newSale;
  };

  const refundSale = async (saleId: string): Promise<void> => {
    if (!requireAdminAccess('sales:refund', 'le remboursement des ventes')) return;
    if (!saleRecoveryReady) {
      showToast('Récupération des données en cours. Réessayez dans un instant.', 'warning');
      return;
    }
    const sale = sales.find(item => item.id === saleId);
    if (!sale) {
      showToast('Vente introuvable.', 'warning');
      return;
    }
    if (sale.status === 'refunded') {
      showToast('Cette vente a déjà été remboursée.', 'warning');
      return;
    }
    const saleKey = sale.syncId || sale.id;
    const refundId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'refund-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    const date = new Date().toISOString();
    const saleAfter: Sale = { ...sale, status: 'refunded', refundOperationId: refundId };
    const customerBefore = sale.customerId
      ? customers.find(customer => customer.id === sale.customerId)
      : undefined;
    if (sale.customerId && !customerBefore) {
      showToast('La fiche client liée à cette vente est introuvable.', 'error');
      return;
    }
    if (sale.paymentMethod === 'credit' && !customerBefore) {
      showToast('Cette vente à crédit ne possède pas de fiche client vérifiable. Remboursement bloqué.', 'error');
      return;
    }
    if (sale.paymentMethod === 'credit' && customerBefore && customerBefore.debtBalance < sale.total) {
      showToast('Cette dette a déjà été partiellement ou totalement réglée. Le remboursement exige un traitement d’avoir client.', 'warning');
      return;
    }
    if (sale.items.some(item => !products.some(product => product.id === item.productId))) {
      showToast('Un produit de cette vente est introuvable. Le remboursement est suspendu pour protéger le stock.', 'error');
      return;
    }
    const customerAfter: Customer | undefined = customerBefore ? {
      ...customerBefore,
      totalSpent: Math.max(0, customerBefore.totalSpent - sale.total),
      ordersCount: Math.max(0, customerBefore.ordersCount - 1),
      loyaltyPoints: Math.max(0, customerBefore.loyaltyPoints - Math.floor(sale.total / 5)),
      debtBalance: sale.paymentMethod === 'credit'
        ? customerBefore.debtBalance - sale.total
        : customerBefore.debtBalance,
      revision: (customerBefore.revision ?? 0) + 1
    } : undefined;
    const quantities = new Map<string, number>();
    for (const item of sale.items) {
      quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    }
    const nextProducts = products.map(product => {
      const returned = quantities.get(product.id) ?? 0;
      return returned ? { ...product, stockQuantity: product.stockQuantity + returned, revision: (product.revision ?? 0) + 1, lastStockOperationId: refundId } : product;
    });
    const nextSales = sales.map(item => item.id === saleId ? saleAfter : item);
    const nextCustomers = customerAfter
      ? customers.map(customer => customer.id === customerAfter.id ? customerAfter : customer)
      : customers;
    try {
      if (isTenant) {
        const actorUid = auth.currentUser?.uid;
        if (!storeId || !actorUid) throw new Error('Session boutique invalide : remboursement non enregistré.');
        const mutation = buildSaleRefundSyncMutation({
          storeId, actorUid, refundId, date,
          saleBefore: sale, saleAfter, customerBefore, customerAfter,
          productsBefore: products.filter(product => quantities.has(product.id)),
          productsAfter: nextProducts.filter(product => quantities.has(product.id))
        });
        // Persist the recovery snapshot and remote intent atomically before changing local collections.
        await syncOutbox.commitSaleRefund(mutation, {
          refundId, saleId: saleKey, storeId, createdAt: date,
          products: nextProducts, customers: nextCustomers, sales: nextSales
        });
      }
      localStorage.setItem(storageKey('PRODUCTS'), JSON.stringify(nextProducts));
      localStorage.setItem(storageKey('SALES'), JSON.stringify(nextSales));
      if (customerAfter) localStorage.setItem(storageKey('CUSTOMERS'), JSON.stringify(nextCustomers));
      setProducts(nextProducts);
      setSales(nextSales);
      if (customerAfter) {
        setCustomers(nextCustomers);
        if (selectedCustomer?.id === customerAfter.id) setSelectedCustomer(customerAfter);
      }
      if (isTenant) requestSyncNow();
      showToast(`Vente ${saleId} remboursée et stock réintégré.`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Impossible de sécuriser le remboursement.', 'error');
    }
  };

  // Expenses
  const addExpense = async (expData: Omit<Expense, 'id'>): Promise<void> => {
    if (!requireAdminAccess('expenses:manage', 'l’enregistrement des dépenses')) return;
    const newExp: Expense = {
      ...expData,
      id: 'exp-' + (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Date.now().toString()),
      revision: 0
    };
    try {
      if (isTenant && storeId) await syncOutbox.enqueue(buildFinancialCreateMutation(storeId, 'expenses', newExp));
      setExpenses(prev => [newExp, ...prev]);
      if (isTenant) requestSyncNow();
      showToast(`Dépense de ${formatMoney(newExp.amount)} enregistrée`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Dépense non sécurisée : réessayez.', 'error');
    }
  };

  const deleteExpense = async (id: string): Promise<void> => {
    if (!requireAdminAccess('expenses:manage', 'la suppression des dépenses')) return;
    const current = expenses.find(expense => expense.id === id);
    if (!current) return;
    try {
      if (isTenant && storeId) {
        const user = auth.currentUser;
        if (!user || !user.emailVerified) throw new Error('Session vérifiée nécessaire pour supprimer une dépense.');
        const membership = await getDoc(doc(getFirestore(auth.app), 'stores', storeId, 'members', user.uid));
        if (!membership.exists() || membership.data().active !== true || membership.data().role !== 'owner') {
          throw new Error('Seul le propriétaire peut supprimer une dépense synchronisée.');
        }
        await syncOutbox.enqueue(buildFinancialDeleteMutation(storeId, 'expenses', current));
      }
      setExpenses(prev => prev.filter(expense => expense.id !== id));
      if (isTenant) requestSyncNow();
      showToast('Dépense supprimée', 'info');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Suppression non sécurisée : réessayez.', 'error');
    }
  };

  // Cash Session
  const openCashSession = async (openingAmount: number): Promise<void> => {
    const next: CashSession = {
      id: 'sess-' + (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Date.now().toString()),
      openedAt: new Date().toISOString(),
      openingAmount,
      cashierName: activeCashier?.name || settings.cashierName,
      status: 'open',
      revision: 0
    };
    try {
      if (isTenant && storeId) await syncOutbox.enqueue(buildFinancialCreateMutation(storeId, 'cashSessions', next));
      setCashSession(next);
      if (isTenant) requestSyncNow();
      showToast(`Session de caisse ouverte avec ${formatMoney(openingAmount)}`, 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Ouverture de caisse non sécurisée.', 'error');
    }
  };

  const closeCashSession = async (actualAmount: number, notes?: string): Promise<void> => {
    if (cashSession.status !== 'open') {
      showToast('Aucune session de caisse ouverte.', 'warning');
      return;
    }
    const cashSalesTotal = sales
      .filter(s => s.status === 'complete' && s.paymentMethod === 'especes' && new Date(s.date) >= new Date(cashSession.openedAt))
      .reduce((sum, s) => sum + s.total, 0);
    const cashExpensesTotal = expenses
      .filter(e => e.paymentMethod === 'especes' && new Date(e.date) >= new Date(cashSession.openedAt))
      .reduce((sum, e) => sum + e.amount, 0);
    const expected = cashSession.openingAmount + cashSalesTotal - cashExpensesTotal;
    const next: CashSession = {
      ...cashSession,
      closedAt: new Date().toISOString(),
      closingAmountExpected: expected,
      closingAmountActual: actualAmount,
      status: 'closed',
      notes,
      revision: (cashSession.revision ?? 0) + 1
    };
    try {
      if (isTenant && storeId) {
        await syncOutbox.enqueue(buildFinancialUpdateMutation(storeId, 'cashSessions', next, cashSession));
      }
      setCashSession(next);
      if (isTenant) requestSyncNow();
      const diff = actualAmount - expected;
      if (Math.abs(diff) < 0.01) showToast('Caisse clôturée avec un solde parfait !', 'success');
      else if (diff > 0) showToast(`Caisse clôturée : Excédent de ${formatMoney(diff)}`, 'warning');
      else showToast(`Caisse clôturée : Écart de caisse de ${formatMoney(diff)}`, 'warning');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Clôture de caisse non sécurisée.', 'error');
    }
  };

  // Settings
  const updateSettings = (newSettings: Partial<BoutiqueSettings>) => {
    if (!requireAdminAccess('settings:manage', 'la modification des paramètres')) return;
    const { adminPin: _legacyPin, adminPinVerifier: _localVerifier, ...safeSettings } = newSettings;
    setSettings((prev) => ({
      ...prev,
      ...safeSettings,
      adminPin: '',
      ...(isTenant ? { adminPinVerifier: undefined } : {})
    }));
    showToast('Paramètres de la boutique enregistrés', 'success');
  };

  const setAdminPin = async (pin: string): Promise<void> => {
    if (!requireAdminAccess('security:manage', 'la modification du PIN administrateur')) throw new Error('Accès administrateur requis pour modifier le PIN.');
    if (!/^\d{4}$/.test(pin)) {
      throw new Error('Le PIN administrateur doit contenir exactement 4 chiffres.');
    }
    if (isTenant) {
      if (!storeId || !auth.currentUser) {
        throw new Error('Une session propriétaire Google vérifiée est nécessaire.');
      }
      await saveStoreAdminPin(auth.currentUser, storeId, pin);
      setSettings((prev) => ({ ...prev, adminPin: '', adminPinVerifier: undefined }));
      showToast('PIN administrateur de la boutique mis à jour sur le cloud.', 'success');
      return;
    }

    const verifier = await createAdminPinVerifier(pin);
    setSettings((prev) => ({ ...prev, adminPin: '', adminPinVerifier: verifier }));
    showToast('PIN administrateur local mis à jour.', 'success');
  };

  const formatMoney = (amount: number, currencyOverride?: 'FC' | 'USD'): string => {
    if (currencyOverride === 'USD') {
      return formatMoneyUSD(amount);
    }
    const formattedNum = new Intl.NumberFormat('fr-FR', {
      maximumFractionDigits: 0
    }).format(Math.round(amount));

    if (settings.currencyPosition === 'before') {
      return `${settings.currencySymbol || 'FC'} ${formattedNum}`;
    }
    return `${formattedNum} ${settings.currencySymbol || 'FC'}`;
  };

  // Data Export & Import
  const getDatabaseSnapshotJSON = (): string => {
    if (!requireAdminAccess('data:backup', 'l’exportation des sauvegardes')) {
      throw new Error('Un accès administrateur est nécessaire pour exporter une sauvegarde.');
    }
    if (!securityReady) {
      throw new Error('La préparation de la sécurité locale doit être terminée avant une sauvegarde.');
    }
    const backupData = {
      version: '2.1',
      exportedAt: new Date().toISOString(),
      settings: { ...settings, adminPin: '' },
      cashiers: cashiers.map(({ pin: _legacyPin, ...cashier }) => cashier),
      products,
      customers,
      sales,
      expenses,
      suppliers,
      purchaseOrders,
      purchaseReceipts,
      supplierPayments,
      supplierRefunds,
      supplierLedgerEntries,
      cashSession
    };
    return JSON.stringify(backupData, null, 2);
  };

  const exportDatabaseJSON = () => {
    try {
      const jsonStr = getDatabaseSnapshotJSON();
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(jsonStr);
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute('href', dataStr);
      downloadAnchor.setAttribute('download', `sauvegarde_boutique_${new Date().toISOString().slice(0, 10)}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();

      showToast('Sauvegarde complète exportée en fichier JSON', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Sauvegarde impossible.', 'warning');
    }
  };

  const importDatabaseJSON = async (jsonData: string): Promise<boolean> => {
    try {
      if (!requireAdminAccess('data:restore', 'la restauration des données')) return false;
      if (!securityReady) {
        throw new Error('La préparation de sécurité locale n’est pas terminée.');
      }
      const parsed = JSON.parse(jsonData);
      let restoredCashiers: Cashier[] | undefined;
      if (parsed.cashiers && Array.isArray(parsed.cashiers)) {
        restoredCashiers = [];
        for (const cashier of parsed.cashiers) {
          restoredCashiers.push(await migrateCashierPin(cashier) as Cashier);
        }
      }

      let restoredSettings: BoutiqueSettings | undefined;
      if (parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
        restoredSettings = mergeRestoredSettings(settings, parsed.settings, isTenant);
        if (isTenant) {
          restoredSettings = { ...restoredSettings, adminPin: '', adminPinVerifier: undefined };
        } else if (restoredSettings.adminPin) {
          const verifier = await createAdminPinVerifier(restoredSettings.adminPin);
          restoredSettings = { ...restoredSettings, adminPin: '', adminPinVerifier: verifier };
        }
      }
      if (parsed.products && Array.isArray(parsed.products)) {
        setProducts(parsed.products);
      }
      if (parsed.customers && Array.isArray(parsed.customers)) {
        setCustomers(parsed.customers);
      }
      if (parsed.sales && Array.isArray(parsed.sales)) {
        setSales(parsed.sales);
      }
      if (parsed.expenses && Array.isArray(parsed.expenses)) {
        setExpenses(parsed.expenses);
      }
      if (parsed.suppliers && Array.isArray(parsed.suppliers)) {
        setSuppliers(parsed.suppliers);
      }
      if (parsed.purchaseOrders && Array.isArray(parsed.purchaseOrders)) {
        setPurchaseOrders(parsed.purchaseOrders);
      }
      if (parsed.purchaseReceipts && Array.isArray(parsed.purchaseReceipts)) {
        setPurchaseReceipts(parsed.purchaseReceipts);
      }
      if (parsed.supplierPayments && Array.isArray(parsed.supplierPayments)) {
        setSupplierPayments(parsed.supplierPayments);
      }
      if (parsed.supplierRefunds && Array.isArray(parsed.supplierRefunds)) {
        setSupplierRefunds(parsed.supplierRefunds);
      }
      if (parsed.supplierLedgerEntries && Array.isArray(parsed.supplierLedgerEntries)) {
        setSupplierLedgerEntries(parsed.supplierLedgerEntries);
      }
      if (restoredCashiers) {
        setCashiers(restoredCashiers);
        setActiveCashierState((current) =>
          restoredCashiers!.find((cashier) => cashier.id === current.id) || restoredCashiers![0] || current
        );
      }
      if (restoredSettings) {
        setSettings(restoredSettings);
      }
      if (parsed.cashSession) {
        setCashSession(parsed.cashSession);
      }
      showToast('Base de données restaurée avec succès !', 'success');
      return true;
    } catch (error) {
      console.error('Échec de la restauration de la sauvegarde.', error);
      showToast(error instanceof Error ? error.message : 'Fichier JSON invalide ou corrompu', 'error');
      return false;
    }
  };

  const resetAllData = () => {
    if (!requireAdminAccess('data:reset', 'la réinitialisation des données')) return;
    setProducts(isTenant ? [] : DEFAULT_PRODUCTS);
    setCustomers(isTenant ? [] : DEFAULT_CUSTOMERS);
    setSales(isTenant ? [] : DEFAULT_SALES);
    setExpenses(isTenant ? [] : DEFAULT_EXPENSES);
    setSuppliers([]);
    setPurchaseOrders([]);
    setPurchaseReceipts([]);
    setSupplierPayments([]);
    setSupplierRefunds([]);
    setSupplierLedgerEntries([]);
    setCashiers(isTenant && storeId ? [createOwnerCashier(storeId)] : DEFAULT_CASHIERS);
    setActiveCashierState(isTenant && storeId ? createOwnerCashier(storeId) : DEFAULT_CASHIERS[0]);
    setSettings(isTenant ? createEmptySettings() : DEFAULT_SETTINGS);
    setCashSession(isTenant ? createEmptyCashSession() : {
      id: 'sess-reset', openedAt: new Date().toISOString(), openingAmount: 150.0,
      cashierName: DEFAULT_SETTINGS.cashierName, status: 'open'
    });
    clearCart();
    showToast('Données réinitialisées au modèle par défaut', 'info');
  };

  return (
    <BoutiqueContext.Provider
      value={{
        workspaceMode,
        setWorkspaceMode,
        saleRecoveryReady,
        isAdminUnlocked,
        unlockAdmin,
        needsAdminPinSetup,
        setAdminPin,
        lockAdmin,
        isScreenLocked,
        lockScreen,
        unlockScreen,
        canUnlockScreenAsOwner,
        unlockScreenAsOwner,
        exchangeRateUSD,
        updateExchangeRate,
        convertFCToUSD,
        convertUSDToFC,
        formatMoneyFC,
        formatMoneyUSD,
        cashiers,
        activeCashier,
        setActiveCashier,
        addCashier,
        updateCashier,
        deleteCashier,
        products,
        addProduct,
        updateProduct,
        deleteProduct,
        adjustStock,
        completeStocktake,
        stocktakeHistory,
        canViewStocktakeHistory,
        cart,
        selectedCustomer,
        setSelectedCustomer,
        addToCart,
        updateCartQuantity,
        removeFromCart,
        clearCart,
        setCartItemDiscount,
        cartGlobalDiscount,
        setCartGlobalDiscount,
        customers,
        addCustomer,
        updateCustomer,
        settleCustomerDebt,
        sales,
        completeSale,
        refundSale,
        lastCompletedSale,
        setLastCompletedSale,
        expenses,
        addExpense,
        deleteExpense,
        suppliers,
        addSupplier,
        updateSupplier,
        archiveSupplier,
        purchaseOrders,
        createPurchaseOrder,
        purchaseReceipts,
        receivePurchaseOrder,
        supplierPayments,
        recordSupplierPayment,
        recordSupplierRefund,
        supplierRefunds,
        supplierLedgerEntries,
        cashSession,
        openCashSession,
        closeCashSession,
        settings,
        updateSettings,
        formatMoney,
        exportDatabaseJSON,
        getDatabaseSnapshotJSON,
        importDatabaseJSON,
        resetAllData,
        toasts,
        showToast,
        removeToast
      }}
    >
      {children}
    </BoutiqueContext.Provider>
  );
};

export const useBoutique = () => {
  const context = useContext(BoutiqueContext);
  if (!context) {
    throw new Error('useBoutique must be used within a BoutiqueProvider');
  }
  return context;
};
