import type { Product, StockMovement } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

export interface StocktakeCountLine {
  productId: string;
  countedQuantity: number;
}

export interface StocktakeProductLine {
  productId: string;
  productName: string;
  quantityBefore: number;
  quantityCounted: number;
  quantityDelta: number;
}

const MAX_STOCKTAKE_LINES = 150;

export const buildStocktakeMutation = (input: {
  storeId: string;
  actorUid: string;
  products: Product[];
  counts: StocktakeCountLine[];
  reason: string;
  createdAt: string;
  operationId: string;
}): PendingSyncMutation => {
  const storeId = input.storeId.trim();
  const actorUid = input.actorUid.trim();
  const reason = input.reason.trim();
  const operationId = input.operationId.trim();

  if (!storeId || storeId.includes('/') || !actorUid || actorUid.includes('/')) {
    throw new Error('Boutique ou auteur invalide pour l’inventaire.');
  }
  if (!operationId || operationId.includes('/') || !Number.isFinite(Date.parse(input.createdAt))) {
    throw new Error('Identifiant ou date d’inventaire invalide.');
  }
  if (!reason || reason.length > 240) {
    throw new Error('La justification est obligatoire et limitée à 240 caractères.');
  }
  if (!Array.isArray(input.counts) || input.counts.length === 0 || input.counts.length > MAX_STOCKTAKE_LINES) {
    throw new Error(`Un inventaire doit contenir entre 1 et ${MAX_STOCKTAKE_LINES} références.`);
  }

  const productsById = new Map(input.products.map(product => [product.id, product]));
  const seen = new Set<string>();
  const productsBefore: Record<string, Product> = {};
  const productsAfter: Record<string, Product> = {};
  const stockDeltas: Record<string, number> = {};
  const stockMovements: StockMovement[] = [];
  const lines: StocktakeProductLine[] = [];

  for (const count of input.counts) {
    const productId = count.productId?.trim();
    if (!productId || productId.includes('/') || seen.has(productId)) {
      throw new Error('Une référence produit est invalide ou présente plusieurs fois.');
    }
    seen.add(productId);
    const product = productsById.get(productId);
    if (!product) throw new Error(`Produit introuvable dans le catalogue : ${productId}.`);
    if (!Number.isSafeInteger(product.stockQuantity) || product.stockQuantity < 0
      || !Number.isSafeInteger(product.revision ?? 0) || (product.revision ?? 0) < 0) {
      throw new Error(`Stock théorique ou révision invalide pour ${product.name}.`);
    }
    if (!Number.isSafeInteger(count.countedQuantity) || count.countedQuantity < 0) {
      throw new Error(`La quantité comptée de ${product.name} doit être un entier positif ou nul.`);
    }

    const delta = count.countedQuantity - product.stockQuantity;
    lines.push({
      productId,
      productName: product.name,
      quantityBefore: product.stockQuantity,
      quantityCounted: count.countedQuantity,
      quantityDelta: delta
    });

    if (delta === 0) continue;

    const after: Product = {
      ...product,
      stockQuantity: count.countedQuantity,
      revision: (product.revision ?? 0) + 1,
      lastStockOperationId: operationId
    };
    productsBefore[productId] = { ...product };
    productsAfter[productId] = after;
    stockDeltas[productId] = delta;
    stockMovements.push({
      id: 'stocktake:' + operationId + ':' + productId,
      productId,
      quantityDelta: delta,
      reason: 'adjustment',
      referenceId: operationId,
      createdAt: input.createdAt,
      createdBy: actorUid
    });
  }

  if (stockMovements.length === 0) {
    throw new Error('Aucun écart constaté : cet inventaire ne nécessite aucune correction de stock.');
  }

  const payload = {
    id: operationId,
    reason,
    lines,
    productsBefore,
    productsAfter,
    stockDeltas,
    stockMovements,
    changedProductCount: stockMovements.length,
    countedProductCount: lines.length,
    createdAt: input.createdAt,
    createdBy: actorUid
  };

  return {
    id: 'stocktake:' + operationId,
    storeId,
    entity: 'stocktakeOperations' as never,
    operation: 'create',
    documentId: operationId,
    payload,
    createdAt: input.createdAt,
    attempts: 0
  };
};
