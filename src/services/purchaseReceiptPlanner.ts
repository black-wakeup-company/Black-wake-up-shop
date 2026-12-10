import type {
  Product,
  PurchaseOrder,
  PurchaseReceipt,
  PurchaseReceiptItem,
  SupplierLedgerEntry
} from '../types/boutique';

export interface PurchaseReceiptPlanInput {
  order: PurchaseOrder;
  products: Product[];
  quantities: Record<string, number>;
  receiptId: string;
  idempotencyKey: string;
  receivedAt: string;
  receivedBy: string;
  notes?: string;
}

export interface PurchaseReceiptPlan {
  order: PurchaseOrder;
  products: Product[];
  receipt: PurchaseReceipt;
  ledgerEntry: SupplierLedgerEntry;
  totalFC: number;
}

const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;
const isValidId = (value: string): boolean =>
  Boolean(value && value === value.trim() && !value.includes('/'));

const toFC = (amount: number, currency: PurchaseOrder['currency'], rate: number): number =>
  roundMoney(currency === 'USD' ? amount * rate : amount);

/**
 * Pure domain planner for receiving goods against an existing purchase order.
 * It computes every local consequence without mutating input objects or writing
 * to storage. The caller must persist the returned aggregate atomically.
 */
export const planPurchaseReceipt = (input: PurchaseReceiptPlanInput): PurchaseReceiptPlan => {
  const { order, products, quantities } = input;
  if (!isValidId(order.id) || !isValidId(order.supplierId)) {
    throw new Error('Identifiant de commande ou de fournisseur invalide.');
  }
  if (!isValidId(input.receiptId) || !isValidId(input.idempotencyKey)) {
    throw new Error('Identifiant de réception ou clé d’idempotence invalide.');
  }
  if (!isValidId(input.receivedBy)) throw new Error('Identifiant du réceptionnaire invalide.');
  if (!input.receivedAt || !Number.isFinite(Date.parse(input.receivedAt))) {
    throw new Error('Date de réception invalide.');
  }
  if (order.status === 'draft' || order.status === 'cancelled' || order.status === 'received') {
    throw new Error('Cette commande ne peut plus recevoir de marchandises.');
  }
  if (!Number.isFinite(order.exchangeRateUsed) || order.exchangeRateUsed <= 0) {
    throw new Error('Le taux de change enregistré sur la commande est invalide.');
  }
  if (!Array.isArray(order.items) || order.items.length === 0) {
    throw new Error('La commande ne contient aucun article.');
  }

  const productById = new Map(products.map(product => [product.id, product]));
  const orderItemIds = new Set<string>();
  const requestedIds = Object.keys(quantities);
  if (requestedIds.length === 0) throw new Error('Aucune quantité reçue n’a été indiquée.');

  let totalFC = 0;
  let totalOriginal = 0;
  const receiptItems: PurchaseReceiptItem[] = [];
  const updatedOrderItems = order.items.map(item => {
    if (!isValidId(item.productId) || orderItemIds.has(item.productId)) {
      throw new Error('La commande contient un identifiant produit invalide ou dupliqué.');
    }
    orderItemIds.add(item.productId);
    const quantity = quantities[item.productId] ?? 0;
    if (!Number.isFinite(quantity) || quantity < 0) {
      throw new Error(`Quantité reçue invalide pour ${item.productName}.`);
    }
    if (quantity === 0) return { ...item };
    if (!Number.isFinite(item.orderedQuantity) || item.orderedQuantity <= 0
      || !Number.isFinite(item.receivedQuantity) || item.receivedQuantity < 0
      || item.receivedQuantity > item.orderedQuantity
      || quantity > item.orderedQuantity - item.receivedQuantity) {
      throw new Error(`La quantité reçue dépasse le reliquat commandé pour ${item.productName}.`);
    }
    if (!Number.isFinite(item.unitCost) || item.unitCost < 0) {
      throw new Error(`Coût d’achat invalide pour ${item.productName}.`);
    }
    const product = productById.get(item.productId);
    if (!product) throw new Error(`Produit introuvable : ${item.productName}.`);
    if (!Number.isFinite(product.stockQuantity) || product.stockQuantity < 0
      || !Number.isFinite(product.purchasePrice) || product.purchasePrice < 0) {
      throw new Error(`Stock ou coût moyen invalide pour ${product.name}.`);
    }

    const unitCostFC = toFC(item.unitCost, order.currency, order.exchangeRateUsed);
    const lineTotalFC = roundMoney(unitCostFC * quantity);
    const nextReceived = item.receivedQuantity + quantity;
    totalFC = roundMoney(totalFC + lineTotalFC);
    totalOriginal = roundMoney(totalOriginal + roundMoney(item.unitCost * quantity));
    receiptItems.push({
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      quantityReceived: quantity,
      unitCost: item.unitCost,
      unitCostFC,
      lineTotalFC
    });
    return { ...item, receivedQuantity: nextReceived };
  });

  if (requestedIds.some(id => !orderItemIds.has(id))) {
    throw new Error('La réception contient un produit qui ne figure pas dans la commande.');
  }
  if (receiptItems.length === 0) {
    throw new Error('La réception doit contenir au moins une quantité positive.');
  }

  const updatedProducts = products.map(product => {
    const received = receiptItems.find(item => item.productId === product.id);
    if (!received) return product;
    const oldQuantity = product.stockQuantity;
    const newQuantity = oldQuantity + received.quantityReceived;
    const weightedCost = oldQuantity === 0
      ? received.unitCostFC
      : roundMoney(((oldQuantity * product.purchasePrice) + received.lineTotalFC) / newQuantity);
    return {
      ...product,
      stockQuantity: newQuantity,
      purchasePrice: weightedCost,
      revision: (product.revision ?? 0) + 1,
      lastStockOperationId: input.idempotencyKey
    };
  });

  const allReceived = updatedOrderItems.every(item => item.receivedQuantity >= item.orderedQuantity);
  const nextStatus = allReceived ? 'received' : 'partially_received';
  const updatedOrder: PurchaseOrder = {
    ...order,
    items: updatedOrderItems,
    status: nextStatus
  };
  const receipt: PurchaseReceipt = {
    id: input.receiptId,
    purchaseOrderId: order.id,
    supplierId: order.supplierId,
    receivedAt: input.receivedAt,
    currency: order.currency,
    exchangeRateUsed: order.exchangeRateUsed,
    items: receiptItems,
    notes: input.notes?.trim() || undefined,
    receivedBy: input.receivedBy,
    idempotencyKey: input.idempotencyKey
  };
  const ledgerEntry: SupplierLedgerEntry = {
    id: `goods-received:${input.receiptId}`,
    supplierId: order.supplierId,
    purchaseOrderId: order.id,
    type: 'goods_received',
    sourceId: input.receiptId,
    date: input.receivedAt,
    currency: order.currency,
    amount: totalOriginal,
    exchangeRateUsed: order.exchangeRateUsed,
    amountFC: totalFC,
    balanceDeltaFC: totalFC,
    description: `Réception de marchandises – commande ${order.id}`,
    createdBy: input.receivedBy
  };

  return { order: updatedOrder, products: updatedProducts, receipt, ledgerEntry, totalFC };
};
