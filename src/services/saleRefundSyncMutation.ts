import type { Customer, Product, Sale, StockMovement } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

const stripUndefined = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, stripUndefined(item)]));
  }
  return value;
};

export interface SaleRefundSyncInput {
  storeId: string;
  actorUid: string;
  refundId: string;
  date: string;
  saleBefore: Sale;
  saleAfter: Sale;
  customerBefore?: Customer;
  customerAfter?: Customer;
  productsBefore: Product[];
  productsAfter: Product[];
}

/** Build an immutable refund event; the adapter applies all linked documents atomically. */
export const buildSaleRefundSyncMutation = (input: SaleRefundSyncInput): PendingSyncMutation => {
  const { saleBefore: before, saleAfter: after, customerBefore, customerAfter } = input;
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();
  const refundId = input.refundId.trim();
  const saleKey = before.syncId || before.id;

  if (!storeId || storeId.includes('/') || !actorUid || actorUid.includes('/')) {
    throw new Error('Boutique ou auteur invalide pour le remboursement.');
  }
  if (!refundId || refundId !== input.refundId || refundId.includes('/')
    || !Number.isFinite(Date.parse(input.date))) {
    throw new Error('Identifiant ou date de remboursement invalide.');
  }
  if (!saleKey || saleKey.includes('/') || before.status !== 'complete'
    || after.status !== 'refunded' || (after.syncId || after.id) !== saleKey
    || after.id !== before.id || after.date !== before.date || after.total !== before.total
    || after.refundOperationId !== refundId
    || !Array.isArray(before.items) || !Array.isArray(after.items)
    || JSON.stringify(after.items) !== JSON.stringify(before.items)) {
    throw new Error('La vente ne peut pas être remboursée ou son instantané a été altéré.');
  }
  if (before.paymentMethod === 'credit' && !customerBefore) {
    throw new Error('Une vente à crédit doit conserver sa fiche client pour être remboursée.');
  }
  if (Boolean(customerBefore) !== Boolean(customerAfter)
    || Boolean(before.customerId) !== Boolean(customerBefore)) {
    throw new Error('Les états client avant/après du remboursement sont incomplets.');
  }

  if (customerBefore && customerAfter) {
    if (before.paymentMethod === 'credit' && customerBefore.debtBalance < before.total) {
      throw new Error('La dette a déjà été partiellement ou totalement réglée. Un remboursement client avec avoir doit être traité séparément.');
    }
    const expectedDebt = before.paymentMethod === 'credit'
      ? customerBefore.debtBalance - before.total
      : customerBefore.debtBalance;
    if (customerBefore.id !== before.customerId || customerAfter.id !== before.customerId
      || customerAfter.createdAt !== customerBefore.createdAt
      || customerAfter.revision !== (customerBefore.revision ?? 0) + 1
      || customerAfter.totalSpent !== Math.max(0, customerBefore.totalSpent - before.total)
      || customerAfter.ordersCount !== Math.max(0, customerBefore.ordersCount - 1)
      || customerAfter.loyaltyPoints !== Math.max(0, customerBefore.loyaltyPoints - Math.floor(before.total / 5))
      || customerAfter.debtBalance !== expectedDebt) {
      throw new Error('La fiche client ne correspond pas aux conséquences du remboursement.');
    }
  }

  const quantities = new Map<string, number>();
  for (const item of before.items) {
    if (!item.productId || item.productId.includes('/')
      || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Ligne de vente invalide pour la réintégration du stock.');
    }
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }
  const productBeforeById: Record<string, unknown> = {};
  const productAfterById: Record<string, unknown> = {};
  const stockDeltas: Record<string, number> = {};
  const beforeById = new Map(input.productsBefore.map(product => [product.id, product]));
  const afterById = new Map(input.productsAfter.map(product => [product.id, product]));
  if (beforeById.size !== quantities.size || afterById.size !== quantities.size) {
    throw new Error('Les instantanés produits doivent couvrir exactement les articles remboursés.');
  }
  for (const [productId, quantity] of quantities) {
    const beforeProduct = beforeById.get(productId);
    const afterProduct = afterById.get(productId);
    const beforeRevision = beforeProduct?.revision ?? 0;
    if (!beforeProduct || !afterProduct || beforeProduct.id !== productId || afterProduct.id !== productId
      || !Number.isSafeInteger(beforeProduct.stockQuantity) || beforeProduct.stockQuantity < 0
      || afterProduct.stockQuantity !== beforeProduct.stockQuantity + quantity
      || !Number.isInteger(beforeRevision) || afterProduct.revision !== beforeRevision + 1
      || afterProduct.lastStockOperationId !== refundId) {
      throw new Error('La quantité ou la révision du produit ne correspond pas au remboursement.');
    }
    productBeforeById[productId] = stripUndefined({ ...beforeProduct });
    productAfterById[productId] = stripUndefined({ ...afterProduct });
    stockDeltas[productId] = quantity;
  }

  const stockMovements: StockMovement[] = [...quantities.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([productId, quantity]) => ({
      id: `refund-${refundId}-${productId}`,
      productId,
      quantityDelta: quantity,
      reason: 'refund',
      referenceId: saleKey,
      createdAt: input.date,
      createdBy: actorUid
    }));

  const payload: Record<string, unknown> = {
    id: refundId,
    saleId: saleKey,
    saleBefore: stripUndefined({ ...before }),
    saleAfter: stripUndefined({ ...after }),
    stockMovements,
    productsBefore: productBeforeById,
    productsAfter: productAfterById,
    stockDeltas,
    createdAt: input.date,
    createdBy: actorUid
  };
  if (customerBefore && customerAfter) {
    payload.customerBefore = stripUndefined({ ...customerBefore });
    payload.customerAfter = stripUndefined({ ...customerAfter });
  }
  return {
    id: `sale-refund-create:${refundId}`,
    storeId,
    entity: 'saleRefundOperations',
    operation: 'create',
    documentId: refundId,
    payload,
    createdAt: input.date,
    attempts: 0
  };
};
