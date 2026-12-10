import type { Product, StockMovement } from '../types/boutique';
import type { PendingSyncMutation } from './syncOutbox';

export const buildStockAdjustmentMutation = (input: {
  storeId: string;
  actorUid: string;
  productBefore: Product;
  delta: number;
  reason: string;
  createdAt: string;
  operationId: string;
}): PendingSyncMutation => {
  const { productBefore, delta } = input;
  const storeId=input.storeId.trim(), actorUid=input.actorUid.trim();
  const reason=input.reason.trim(), operationId=input.operationId.trim();
  if(!storeId||storeId.includes('/')||!actorUid||actorUid.includes('/')) throw new Error('Boutique ou auteur invalide pour l’ajustement.');
  if(!productBefore.id||productBefore.id.includes('/')||!Number.isSafeInteger(productBefore.stockQuantity)
    ||productBefore.stockQuantity<0||!Number.isSafeInteger(productBefore.revision??0)||(productBefore.revision??0)<0)
    throw new Error('Instantané initial du produit invalide.');
  if(!Number.isSafeInteger(delta)||delta===0) throw new Error('La variation de stock doit être un entier non nul.');
  if(productBefore.stockQuantity+delta<0) throw new Error('Le stock ne peut pas devenir négatif.');
  if(!reason||reason.length>240) throw new Error('La justification est obligatoire et limitée à 240 caractères.');
  if(!operationId||operationId.includes('/')||!Number.isFinite(Date.parse(input.createdAt))) throw new Error('Identifiant ou date d’ajustement invalide.');
  const productAfter:Product={
    ...productBefore,
    stockQuantity:productBefore.stockQuantity+delta,
    revision:(productBefore.revision??0)+1,
    lastStockOperationId:operationId
  };
  const movement:StockMovement={
    id:'adjustment:'+operationId+':'+productBefore.id,
    productId:productBefore.id,
    quantityDelta:delta,
    reason:'adjustment',
    referenceId:operationId,
    createdAt:input.createdAt,
    createdBy:actorUid
  };
  const payload={
    id:operationId,
    productId:productBefore.id,
    productBefore:{...productBefore},
    productAfter,
    quantityBefore:productBefore.stockQuantity,
    quantityAfter:productAfter.stockQuantity,
    quantityDelta:delta,
    reason,
    movement,
    createdAt:input.createdAt,
    createdBy:actorUid
  };
  return {
    id:'stock-adjustment:'+operationId,
    storeId,
    entity:'stockAdjustmentOperations',
    operation:'create',
    documentId:operationId,
    payload,
    createdAt:input.createdAt,
    attempts:0
  };
};
