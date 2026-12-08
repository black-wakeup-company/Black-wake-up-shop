import type {
  Supplier,
  SupplierPayment,
  SupplierPaymentMethod,
  SupplierLedgerEntry,
  SupplierTransactionAllocation,
  TransactionCurrency
} from '../types/boutique';

export interface SupplierPaymentPlanInput {
  supplier: Supplier;
  amount: number;
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  paymentMethod: SupplierPaymentMethod;
  allocations: SupplierTransactionAllocation[];
  outstandingByOrder: Record<string, number>;
  paymentId: string;
  date: string;
  createdBy: string;
  reference?: string;
  notes?: string;
}

export interface SupplierPaymentPlan {
  payment: SupplierPayment;
  ledgerEntries: SupplierLedgerEntry[];
  amountFC: number;
  unallocatedCreditFC: number;
}

export const planSupplierPayment = (input: SupplierPaymentPlanInput): SupplierPaymentPlan => {
  if (!input.supplier.id.trim() || !input.supplier.active) throw new Error('Le fournisseur est introuvable ou archivé.');
  if (!input.paymentId.trim() || !input.createdBy.trim()) throw new Error('Identifiant de paiement ou auteur invalide.');
  if (!Number.isFinite(Date.parse(input.date))) throw new Error('La date du paiement est invalide.');
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('Le montant du paiement doit être strictement positif.');
  if (!Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed <= 0) throw new Error('Le taux de change doit être strictement positif.');
  const amountFC = Math.round((input.currency === 'USD' ? input.amount * input.exchangeRateUsed : input.amount) * 100) / 100;
  if (!Array.isArray(input.allocations)) throw new Error('Les affectations du paiement sont invalides.');

  const seen = new Set<string>();
  const allocations = input.allocations.map((allocation) => {
    const purchaseOrderId = allocation.purchaseOrderId.trim();
    if (!purchaseOrderId || seen.has(purchaseOrderId)) throw new Error('Une commande ne peut être affectée qu’une seule fois.');
    seen.add(purchaseOrderId);
    if (!Number.isFinite(allocation.amount) || allocation.amount <= 0) throw new Error('Chaque affectation doit être strictement positive.');
    const outstanding = input.outstandingByOrder[purchaseOrderId];
    if (!Number.isFinite(outstanding) || outstanding <= 0) throw new Error('La commande sélectionnée ne présente aucune dette à régler.');
    if (allocation.amount > outstanding + 0.01) throw new Error('Une affectation dépasse le solde dû sur cette commande.');
    return { purchaseOrderId, amount: Math.round(allocation.amount * 100) / 100 };
  });
  const allocatedFC = Math.round(allocations.reduce((sum, item) => sum + item.amount, 0) * 100) / 100;
  if (allocatedFC > amountFC + 0.01) throw new Error('Le total affecté dépasse le montant du paiement.');
  const unallocatedCreditFC = Math.max(0, Math.round((amountFC - allocatedFC) * 100) / 100);
  const payment: SupplierPayment = {
    id: input.paymentId,
    supplierId: input.supplier.id,
    date: input.date,
    type: allocations.length === 0 ? 'advance' : 'payment',
    amount: input.amount,
    currency: input.currency,
    exchangeRateUsed: input.exchangeRateUsed,
    amountFC,
    paymentMethod: input.paymentMethod,
    allocations,
    reference: input.reference?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    createdBy: input.createdBy
  };
  const ledgerEntries: SupplierLedgerEntry[] = allocations.map((allocation, index) => {
    const amount = input.currency === 'USD'
      ? Math.round((allocation.amount / input.exchangeRateUsed) * 100) / 100
      : allocation.amount;
    return {
      id: `${input.paymentId}-alloc-${index + 1}`,
      supplierId: input.supplier.id,
      purchaseOrderId: allocation.purchaseOrderId,
      type: 'payment',
      sourceId: input.paymentId,
      date: input.date,
      currency: input.currency,
      amount,
      exchangeRateUsed: input.exchangeRateUsed,
      amountFC: allocation.amount,
      balanceDeltaFC: -allocation.amount,
      description: 'Règlement affecté à une commande fournisseur',
      createdBy: input.createdBy
    };
  });
  if (unallocatedCreditFC > 0) {
    ledgerEntries.push({
      id: `${input.paymentId}-credit`,
      supplierId: input.supplier.id,
      type: 'payment',
      sourceId: input.paymentId,
      date: input.date,
      currency: input.currency,
      amount: input.currency === 'USD'
        ? Math.round((unallocatedCreditFC / input.exchangeRateUsed) * 100) / 100
        : unallocatedCreditFC,
      exchangeRateUsed: input.exchangeRateUsed,
      amountFC: unallocatedCreditFC,
      balanceDeltaFC: -unallocatedCreditFC,
      description: 'Avance fournisseur non encore affectée',
      createdBy: input.createdBy
    });
  }
  return { payment, ledgerEntries, amountFC, unallocatedCreditFC };
};
