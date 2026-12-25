import type { AdminPinVerifier } from '../utils/adminPinCrypto';

export interface Product {
  id: string;
  /** Monotonic cloud revision; absent legacy records are treated as revision 0. */
  revision?: number;
  /** Last immutable sale/refund event applied to this stock snapshot. */
  lastStockOperationId?: string;
  name: string;
  sku: string;
  barcode: string;
  category: string;
  purchasePrice: number; // Stored in FC; represents the current weighted average purchase cost
  salePrice: number; // Stored in FC
  currencyInput?: 'FC' | 'USD';
  stockQuantity: number;
  minStockThreshold: number;
  image?: string;
  unit: string;
  description?: string;
  createdAt: string;
}

export interface CartItem {
  product: Product;
  quantity: number;
  discountPercentage: number;
  customPrice?: number;
}

export interface Customer {
  id: string;
  /** Monotonic cloud revision; absent legacy records are treated as revision 0. */
  revision?: number;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  totalSpent: number;
  ordersCount: number;
  loyaltyPoints: number;
  debtBalance: number; // positive means customer owes money to boutique
  notes?: string;
  createdAt: string;
}

export interface SaleItem {
  productId: string;
  productName: string;
  sku: string;
  quantity: number;
  purchasePrice: number;
  unitPrice: number;
  discountPercentage: number;
  total: number;
}

export type PaymentMethod = 'especes' | 'carte' | 'mobile_money' | 'virement' | 'credit';

export interface Sale {
  id: string; // Human-readable receipt number, e.g. VTE-2026-0042
  syncId?: string; // Stable technical identity for future multi-device synchronization
  date: string;
  cashierName: string;
  customerId?: string;
  customerName: string;
  items: SaleItem[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number; // in FC
  paymentMethod: PaymentMethod;
  paidInCurrency: 'FC' | 'USD';
  exchangeRateUsed: number;
  amountReceived: number; // in paid currency
  changeGiven: number; // in change currency
  changeCurrency: 'FC' | 'USD';
  status: 'complete' | 'refunded';
  /** Immutable event id that authorized a refund status transition. */
  refundOperationId?: string;
  notes?: string;
}

export type ExpenseCategory = 'loyer' | 'electricite' | 'salaires' | 'fournitures' | 'transport' | 'autre';

export interface Expense {
  id: string;
  revision?: number;
  date: string;
  title: string;
  category: ExpenseCategory;
  amount: number;
  currency?: 'FC' | 'USD';
  paymentMethod: PaymentMethod;
  notes?: string;
}

export interface CashSession {
  id: string;
  revision?: number;
  openedAt: string;
  closedAt?: string;
  openingAmount: number;
  closingAmountExpected?: number;
  closingAmountActual?: number;
  cashierName: string;
  status: 'open' | 'closed';
  notes?: string;
}

export interface StockMovement {
  id: string;
  productId: string;
  quantityDelta: number;
  reason: 'sale' | 'refund' | 'restock' | 'adjustment';
  referenceId?: string;
  createdAt: string;
  createdBy: string;
}

export interface Cashier {
  id: string;
  name: string;
  /** Legacy plaintext field: read only during migration and never persisted again. */
  pin?: string;
  /** Salted PBKDF2 verifier used for personal cashier PIN validation. */
  pinVerifier?: AdminPinVerifier;
  role: 'admin' | 'caissier';
  active: boolean;
  avatarColor?: string;
}

export type WorkspaceMode = 'caisse' | 'admin';

/** Supplier and procurement domain types. Monetary source amounts retain their original currency. */
export type TransactionCurrency = 'FC' | 'USD';
export type SupplierPaymentMethod = Exclude<PaymentMethod, 'credit'>;

export interface Supplier {
  id: string;
  /** Monotonic cloud revision; absent legacy records are treated as revision 0. */
  revision?: number;
  name: string;
  phone: string;
  email?: string;
  address?: string;
  contactPerson?: string;
  taxOrBusinessId?: string;
  notes?: string;
  active: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface PurchaseOrderItem {
  productId: string;
  productName: string; // Snapshot at order time
  sku: string; // Snapshot at order time
  unit: string;
  orderedQuantity: number;
  receivedQuantity: number;
  unitCost: number; // In the purchase order currency
  lineTotal: number; // In the purchase order currency
}

export type PurchaseOrderStatus =
  | 'draft'
  | 'ordered'
  | 'partially_received'
  | 'received'
  | 'cancelled';

export interface PurchaseOrder {
  id: string;
  supplierId: string;
  supplierName: string; // Snapshot for historical reports
  orderDate: string;
  expectedDate?: string;
  status: PurchaseOrderStatus;
  currency: TransactionCurrency;
  exchangeRateUsed: number; // FC per 1 USD, captured when the order is confirmed
  items: PurchaseOrderItem[];
  subtotal: number; // In order currency
  total: number; // In order currency
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface PurchaseReceiptItem {
  productId: string;
  productName: string;
  sku: string;
  quantityReceived: number; // Actual quantity received in this receipt
  unitCost: number; // Original order currency
  unitCostFC: number; // Converted using the order's saved exchange rate
  lineTotalFC: number;
}

export interface PurchaseReceipt {
  id: string;
  purchaseOrderId: string;
  supplierId: string;
  receivedAt: string;
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  items: PurchaseReceiptItem[];
  notes?: string;
  receivedBy: string;
  idempotencyKey: string; // Prevents the same receipt from being applied twice
}

export interface SupplierTransactionAllocation {
  purchaseOrderId: string;
  amount: number; // Allocated amount in FC
}

export interface SupplierPayment {
  id: string;
  supplierId: string;
  date: string;
  type: 'advance' | 'payment';
  amount: number; // Original amount in currency
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  amountFC: number; // Historical FC equivalent
  paymentMethod: SupplierPaymentMethod;
  allocations: SupplierTransactionAllocation[]; // Empty means the amount remains supplier credit
  reference?: string;
  notes?: string;
  createdBy: string;
}

export interface SupplierRefund {
  id: string;
  supplierId: string;
  date: string;
  amount: number; // Original amount in currency
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  amountFC: number; // Historical FC equivalent
  paymentMethod: SupplierPaymentMethod;
  allocations: SupplierTransactionAllocation[]; // Identifies the order(s) or advance being refunded
  relatedPaymentId?: string;
  reference?: string;
  reason?: string;
  notes?: string;
  receivedBy: string;
}

export type SupplierLedgerEntryType =
  | 'goods_received'
  | 'payment'
  | 'supplier_refund'
  | 'credit_allocation'
  | 'reversal';

export interface SupplierLedgerEntry {
  id: string;
  supplierId: string;
  purchaseOrderId?: string; // Omitted for unallocated supplier credit
  type: SupplierLedgerEntryType;
  sourceId: string; // ID of the receipt, payment, refund, or reversed entry
  date: string;
  currency: TransactionCurrency;
  amount: number; // Original currency amount
  exchangeRateUsed: number;
  amountFC: number;
  balanceDeltaFC: number; // Positive: boutique owes supplier more; negative: supplier credit/payment reduces it
  description?: string;
  createdBy: string;
}

export interface BoutiqueSettings {
  boutiqueName: string;
  slogan: string;
  address: string;
  phone: string;
  email: string;
  nifOrSiret: string;
  currencySymbol: string; // 'FC' by default
  currencyPosition: 'before' | 'after';
  exchangeRateUSD: number; // Taux du jour: e.g. 2850 FC pour 1 $ USD
  secondaryCurrencySymbol: string; // '$'
  taxRate: number; // e.g. 16 for 16% TVA in DRC or 0
  taxEnabled: boolean;
  receiptFooterMessage: string;
  cashierName: string;
  /** Legacy plaintext PIN field; always empty after security migration. */
  adminPin: string;
  /** Salted local verifier; tenant admin PINs remain in the cloud service. */
  adminPinVerifier?: AdminPinVerifier;
  logo?: string; // base64 data URL or image path
}
