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

export interface SaleOperationInput {
  storeId: string;
  actorUid: string;
  sale: Sale;
  customerBefore?: Customer;
  customerAfter?: Customer;
  productsBefore: Product[];
  productsAfter: Product[];
}

/**
 * Builds one immutable intent for a complete sale. The operation carries all
 * documents that must later be committed together by the Firestore adapter.
 * It does not perform I/O and is safe to rebuild after an interrupted retry.
 */
export const buildSaleOperationMutation = (input: SaleOperationInput): PendingSyncMutation => {
  const { sale, customerBefore, customerAfter } = input;
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();

  if (!storeId || storeId.includes('/') || !actorUid || actorUid.includes('/')) {
    throw new Error('Boutique ou auteur invalide pour la vente.');
  }
  if (!sale.syncId || sale.syncId !== sale.syncId.trim() || sale.syncId.includes('/')) {
    throw new Error('Identifiant technique de vente manquant ou invalide.');
  }
  if (!sale.date || !Number.isFinite(Date.parse(sale.date)) || sale.status !== 'complete') {
    throw new Error('Date ou état de vente invalide.');
  }
  if (!Array.isArray(sale.items) || sale.items.length === 0 || sale.items.length > 100) {
    throw new Error('La vente doit contenir entre 1 et 100 lignes.');
  }
  if (!Number.isFinite(sale.total) || sale.total < 0) throw new Error('Montant de vente invalide.');
  if (sale.paymentMethod === 'credit' && !sale.customerId) {
    throw new Error('Une vente à crédit doit être associée à un client.');
  }
  if (Boolean(customerBefore) !== Boolean(customerAfter)) {
    throw new Error('Les états avant et après du client doivent être fournis ensemble.');
  }
  if (sale.customerId && (!customerBefore || !customerAfter)) {
    throw new Error('La fiche client est requise pour synchroniser les statistiques de cette vente.');
  }
  if (!sale.customerId && (customerBefore || customerAfter)) {
    throw new Error('Une vente comptoir ne peut pas modifier une fiche client.');
  }

  if (customerBefore && customerAfter) {
    const beforeRevision = customerBefore.revision ?? 0;
    const afterRevision = customerAfter.revision ?? 0;
    const expectedDebt = customerBefore.debtBalance + (sale.paymentMethod === 'credit' ? sale.total : 0);
    if (customerBefore.id !== sale.customerId || customerAfter.id !== sale.customerId
      || customerAfter.createdAt !== customerBefore.createdAt
      || !Number.isInteger(beforeRevision) || !Number.isInteger(afterRevision)
      || afterRevision !== beforeRevision + 1
      || customerAfter.totalSpent !== customerBefore.totalSpent + sale.total
      || customerAfter.ordersCount !== customerBefore.ordersCount + 1
      || customerAfter.loyaltyPoints !== customerBefore.loyaltyPoints + Math.floor(sale.total / 5)
      || customerAfter.debtBalance !== expectedDebt) {
      throw new Error('La mise à jour du client ne correspond pas aux conséquences de la vente.');
    }
  }

  const quantities = new Map<string, number>();
  for (const item of sale.items) {
    if (!item.productId || item.productId !== item.productId.trim() || item.productId.includes('/')
      || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Ligne de vente ou quantité invalide.');
    }
    quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
  }

  const productBeforeById: Record<string, unknown> = {};
  const productAfterById: Record<string, unknown> = {};
  const stockDeltas: Record<string, number> = {};
  const beforeById = new Map(input.productsBefore.map(product => [product.id, product]));
  const afterById = new Map(input.productsAfter.map(product => [product.id, product]));
  if (beforeById.size !== quantities.size || afterById.size !== quantities.size) {
    throw new Error('Les instantanés produits doivent couvrir exactement les articles de la vente.');
  }
  for (const [productId, quantity] of quantities) {
    const beforeProduct = beforeById.get(productId);
    const afterProduct = afterById.get(productId);
    const beforeRevision = beforeProduct?.revision ?? 0;
    if (!beforeProduct || !afterProduct || beforeProduct.id !== productId || afterProduct.id !== productId
      || !Number.isSafeInteger(beforeProduct.stockQuantity) || beforeProduct.stockQuantity < quantity
      || afterProduct.stockQuantity !== beforeProduct.stockQuantity - quantity
      || !Number.isInteger(beforeRevision) || afterProduct.revision !== beforeRevision + 1
      || afterProduct.lastStockOperationId !== sale.syncId) {
      throw new Error('La quantité ou la révision du produit ne correspond pas à la vente.');
    }
    productBeforeById[productId] = stripUndefined({ ...beforeProduct });
    productAfterById[productId] = stripUndefined({ ...afterProduct });
    stockDeltas[productId] = -quantity;
  }

  const stockMovements: StockMovement[] = [...quantities.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([productId, quantity]) => ({
      id: `sale-${sale.syncId}-${productId}`,
      productId,
      quantityDelta: -quantity,
      reason: 'sale',
      referenceId: sale.syncId as string,
      createdAt: sale.date,
      createdBy: actorUid
    }));

  const payload: Record<string, unknown> = {
    id: sale.syncId,
    sale: stripUndefined({ ...sale }),
    stockMovements,
    productsBefore: productBeforeById,
    productsAfter: productAfterById,
    stockDeltas,
    createdAt: sale.date,
    createdBy: actorUid
  };
  if (customerBefore && customerAfter) {
    payload.customerBefore = stripUndefined({ ...customerBefore });
    payload.customerAfter = stripUndefined({ ...customerAfter });
  }

  return {
    id: `sale-operation:${sale.syncId}`,
    storeId,
    entity: 'saleOperations',
    operation: 'create',
    documentId: sale.syncId,
    payload,
    createdAt: sale.date,
    attempts: 0
  };
};
