import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStocktakeMutation } from '../src/services/stocktakeSyncMutation.ts';

const products = [
  { id:'p-1', name:'Riz', sku:'R1', barcode:'', category:'Alimentaire', purchasePrice:2, salePrice:3, stockQuantity:10, minStockThreshold:2, unit:'kg', revision:4, createdAt:'2026-12-10T08:00:00.000Z' },
  { id:'p-2', name:'Huile', sku:'H1', barcode:'', category:'Alimentaire', purchasePrice:4, salePrice:6, stockQuantity:5, minStockThreshold:1, unit:'L', revision:1, createdAt:'2026-12-10T08:00:00.000Z' }
];
const build = (overrides={}) => buildStocktakeMutation({
  storeId:'store-1', actorUid:'owner-1', products,
  counts:[{productId:'p-1',countedQuantity:8},{productId:'p-2',countedQuantity:5}],
  reason:'Inventaire physique du jour', createdAt:'2026-12-11T09:00:00.000Z',
  operationId:'stocktake-001', ...overrides
});

test('builds one immutable stocktake aggregate and omits zero-delta product writes', () => {
  const mutation=build();
  assert.equal(mutation.entity,'stocktakeOperations');
  assert.equal(mutation.operation,'create');
  assert.equal(mutation.payload.countedProductCount,2);
  assert.equal(mutation.payload.changedProductCount,1);
  assert.deepEqual(Object.keys(mutation.payload.productsBefore),['p-1']);
  assert.equal(mutation.payload.productsAfter['p-1'].stockQuantity,8);
  assert.equal(mutation.payload.productsAfter['p-1'].revision,5);
  assert.equal(mutation.payload.stockDeltas['p-1'],-2);
  assert.equal(mutation.payload.stockMovements[0].id,'stocktake:stocktake-001:p-1');
});

test('rejects duplicate, unknown and invalid counted products', () => {
  assert.throws(()=>build({counts:[{productId:'p-1',countedQuantity:8},{productId:'p-1',countedQuantity:7}]}),/plusieurs fois/);
  assert.throws(()=>build({counts:[{productId:'missing',countedQuantity:1}]}),/introuvable/);
  assert.throws(()=>build({counts:[{productId:'p-1',countedQuantity:-1}]}),/entier positif/);
  assert.throws(()=>build({counts:[{productId:'p-1',countedQuantity:1.5}]}),/entier positif/);
});

test('requires a non-empty reason and valid tenant identity', () => {
  assert.throws(()=>build({reason:'  '}),/justification est obligatoire/);
  assert.throws(()=>build({storeId:'bad/store'}),/Boutique ou auteur invalide/);
  const unchanged = build({counts:[{productId:'p-1',countedQuantity:10}]});
  assert.equal(unchanged.payload.stockMovements.length,0);
  assert.equal(unchanged.payload.countedProductCount,1);
});

test('enforces the Firestore-safe line limit', () => {
  const many=Array.from({length:151},(_,i)=>({id:'p-'+i,name:'P'+i,stockQuantity:1,revision:0}));
  assert.throws(()=>build({products:many,counts:many.map(p=>({productId:p.id,countedQuantity:2}))}),/entre 1 et 150/);
});
