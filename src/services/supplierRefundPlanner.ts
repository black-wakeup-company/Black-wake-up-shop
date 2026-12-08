import type {
  Supplier,
  SupplierRefund,
  SupplierLedgerEntry,
  SupplierPaymentMethod,
  SupplierTransactionAllocation,
  TransactionCurrency
} from '../types/boutique';

export interface SupplierRefundPlanInput {
  supplier: Supplier;
  amount: number;
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  paymentMethod: SupplierPaymentMethod;
  allocations: SupplierTransactionAllocation[];
  outstandingByOrder: Record<string, number>;
  refundId: string;
  date: string;
  receivedBy: string;
  relatedPaymentId?: string;
  reference?: string;
  reason?: string;
  notes?: string;
}

export interface SupplierRefundPlan {
  refund: SupplierRefund;
  ledgerEntries: SupplierLedgerEntry[];
  amountFC: number;
}

const roundMoney = (value: number): number =>
  Math.round((value + Number.EPSILON) * 100) / 100;

const validId = (value: string): boolean =>
  Boolean(value && value === value.trim() && !value.includes('/'));

export const planSupplierRefund = (input: SupplierRefundPlanInput): SupplierRefundPlan => {
  if (!validId(input.supplier.id) || !input.supplier.active) {
    throw new Error('Le fournisseur est introuvable ou archivé.');
  }
  if (!validId(input.refundId) || !validId(input.receivedBy)) {
    throw new Error('Identifiant de remboursement ou réceptionnaire invalide.');
  }
  if (!Number.isFinite(Date.parse(input.date))) throw new Error('La date du remboursement est invalide.');
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error('Le montant remboursé doit être strictement positif.');
  }
  if (!Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed <= 0) {
    throw new Error('Le taux de change doit être strictement positif.');
  }
  if (input.relatedPaymentId && !validId(input.relatedPaymentId)) {
    throw new Error('La référence du paiement initial est invalide.');
  }

  const amountFC = roundMoney(input.currency === 'USD'
    ? input.amount * input.exchangeRateUsed
    : input.amount);
  if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
    throw new Error('Le remboursement doit être affecté à au moins une commande.');
  }

  const seen = new Set<string>();
  const allocations = input.allocations.map((allocation) => {
    const purchaseOrderId = allocation.purchaseOrderId;
    if (!validId(purchaseOrderId) || seen.has(purchaseOrderId)) {
      throw new Error('Une commande ne peut être affectée qu’une seule fois.');
    }
    seen.add(purchaseOrderId);
    if (!Number.isFinite(allocation.amount) || allocation.amount <= 0) {
      throw new Error('Chaque affectation doit être strictement positive.');
    }
    const outstanding = input.outstandingByOrder[purchaseOrderId];
    if (!Number.isFinite(outstanding) || outstanding <= 0) {
      throw new Error('La commande sélectionnée ne présente aucun solde dû à réduire.');
    }
    if (allocation.amount > outstanding + 0.01) {
      throw new Error('Le remboursement dépasse le solde dû sur cette commande.');
    }
    return { purchaseOrderId, amount: roundMoney(allocation.amount) };
  });

  const allocatedFC = roundMoney(allocations.reduce((sum, item) => sum + item.amount, 0));
  if (Math.abs(allocatedFC - amountFC) > 0.01) {
    throw new Error('Le montant du remboursement doit être entièrement affecté aux commandes.');
  }

  const refund: SupplierRefund = {
    id: input.refundId,
    supplierId: input.supplier.id,
    date: input.date,
    amount: input.amount,
    currency: input.currency,
    exchangeRateUsed: input.exchangeRateUsed,
    amountFC,
    paymentMethod: input.paymentMethod,
    allocations,
    relatedPaymentId: input.relatedPaymentId?.trim() || undefined,
    reference: input.reference?.trim() || undefined,
    reason: input.reason?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    receivedBy: input.receivedBy
  };

  const ledgerEntries: SupplierLedgerEntry[] = allocations.map((allocation, index) => ({
    id: `supplier-refund:${input.refundId}:${index + 1}`,
    supplierId: input.supplier.id,
    purchaseOrderId: allocation.purchaseOrderId,
    type: 'supplier_refund',
    sourceId: input.refundId,
    date: input.date,
    currency: input.currency,
    amount: input.currency === 'USD'
      ? roundMoney(allocation.amount / input.exchangeRateUsed)
      : allocation.amount,
    exchangeRateUsed: input.exchangeRateUsed,
    amountFC: allocation.amount,
    // A supplier credit note/refund reduces the outstanding payable balance.
    balanceDeltaFC: -allocation.amount,
    description: input.reason?.trim() || 'Remboursement fournisseur imputé à une commande',
    createdBy: input.receivedBy
  }));

  return { refund, ledgerEntries, amountFC };
};
