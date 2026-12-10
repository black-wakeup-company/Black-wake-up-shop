import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStockAdjustmentMutation } from '../src/services/stockAdjustmentSyncMutation.ts';

const product={id:'product-1',name:'Produit',sku:'P-1',barcode:'',category:'Divers',purchasePrice:5,
  salePrice:8,stockQuantity:10,minStockThreshold:2,unit:'piece',revision:4,createdAt:'2026-12-10T10:00:00.000Z'};
const build=(overrides={})=>buildStockAdjustmentMutation({
  storeId:'store-1',actorUid:'owner-1',productBefore:product,delta:-3,
  reason:'Casse constatée',createdAt:'2026-12-10T10:30:00.000Z',operationId:'stock-adjustment-1',...overrides
});
test('builds a tenant-scoped immutable stock adjustment with before/after snapshots',()=>{
 const mutation=build();
 assert.equal(mutation.entity,'stockAdjustmentOperations');
 assert.equal(mutation.operation,'create');
 assert.equal(mutation.documentId,'stock-adjustment-1');
 assert.equal(mutation.payload.quantityBefore,10);
 assert.equal(mutation.payload.quantityAfter,7);
 assert.equal(mutation.payload.productAfter.revision,5);
 assert.equal(mutation.payload.productAfter.lastStockOperationId,'stock-adjustment-1');
 assert.equal(mutation.payload.movement.quantityDelta,-3);
 assert.equal(mutation.payload.movement.reason,'adjustment');
 assert.equal(mutation.payload.movement.createdBy,'owner-1');
});
test('rejects zero, fractional and negative-result adjustments',()=>{
 assert.throws(()=>build({delta:0}),/entier non nul/);
 assert.throws(()=>build({delta:1.5}),/entier non nul/);
 assert.throws(()=>build({delta:-11}),/stock ne peut pas devenir négatif/);
});
test('requires a reason and valid tenant/product identifiers',()=>{
 assert.throws(()=>build({reason:'   '}),/justification est obligatoire/);
 assert.throws(()=>build({storeId:'bad/store'}),/Boutique ou auteur invalide/);
 assert.throws(()=>build({operationId:'bad/id'}),/Identifiant ou date/);
});
