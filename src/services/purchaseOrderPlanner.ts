import type { Product, PurchaseOrder, PurchaseOrderItem, Supplier, TransactionCurrency } from '../types/boutique';

export interface PurchaseOrderLineInput {
  productId: string;
  quantity: number;
  unitCost: number;
}

export interface PurchaseOrderPlanInput {
  supplier: Supplier;
  products: Product[];
  lines: PurchaseOrderLineInput[];
  orderId: string;
  currency: TransactionCurrency;
  exchangeRateUsed: number;
  orderDate: string;
  createdAt: string;
  createdBy: string;
  expectedDate?: string;
  notes?: string;
}

const requireText = (value: string, label: string): string => {
  const clean = value.trim();
  if (!clean) throw new Error(`${label} est obligatoire.`);
  return clean;
};

export const planPurchaseOrder = (input: PurchaseOrderPlanInput): PurchaseOrder => {
  const orderId = requireText(input.orderId, 'L’identifiant de commande');
  const createdBy = requireText(input.createdBy, 'Le créateur de la commande');
  const orderDate = requireText(input.orderDate, 'La date de commande');
  const createdAt = requireText(input.createdAt, 'La date de création');

  if (!input.supplier.id.trim() || !input.supplier.active) {
    throw new Error('Le fournisseur est introuvable ou archivé.');
  }
  if (!Number.isFinite(Date.parse(orderDate)) || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error('Les dates de commande et de création doivent être valides.');
  }
  if (input.expectedDate && (!Number.isFinite(Date.parse(input.expectedDate)) || input.expectedDate < orderDate.slice(0, 10))) {
    throw new Error('La date de livraison prévue est invalide ou antérieure à la commande.');
  }
  if (!Number.isFinite(input.exchangeRateUsed) || input.exchangeRateUsed <= 0) {
    throw new Error('Le taux de change doit être strictement positif.');
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) {
    throw new Error('Ajoutez au moins un article à la commande.');
  }

  const seen = new Set<string>();
  const items: PurchaseOrderItem[] = input.lines.map((line) => {
    const productId = requireText(line.productId, 'L’identifiant de l’article');
    if (seen.has(productId)) throw new Error('Un article ne peut apparaître qu’une seule fois dans la commande.');
    seen.add(productId);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new Error('Chaque quantité commandée doit être un entier strictement positif.');
    }
    if (!Number.isFinite(line.unitCost) || line.unitCost < 0) {
      throw new Error('Le coût unitaire doit être un nombre positif ou nul.');
    }
    const product = input.products.find((candidate) => candidate.id === productId);
    if (!product) throw new Error(`Article introuvable : ${productId}.`);
    const lineTotal = Math.round(line.quantity * line.unitCost * 100) / 100;
    return {
      productId,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      orderedQuantity: line.quantity,
      receivedQuantity: 0,
      unitCost: line.unitCost,
      lineTotal
    };
  });

  const subtotal = Math.round(items.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;
  return {
    id: orderId,
    supplierId: input.supplier.id,
    supplierName: input.supplier.name,
    orderDate,
    expectedDate: input.expectedDate || undefined,
    status: 'ordered',
    currency: input.currency,
    exchangeRateUsed: input.exchangeRateUsed,
    items,
    subtotal,
    total: subtotal,
    notes: input.notes?.trim() || undefined,
    createdAt,
    createdBy
  };
};
