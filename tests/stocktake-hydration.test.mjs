import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeStocktakeOperations } from '../src/services/stocktakeHydration.ts';

const op=(overrides={})=>({
  id:'inv-1', reason:'Comptage physique', createdAt:'2026-12-11T09:00:00.000Z',
  createdBy:'owner-1', countedProductCount:2, changedProductCount:1,
  lines:[
    {productId:'p1',productName:'Riz',quantityBefore:10,quantityCounted:8,quantityDelta:-2},
    {productId:'p2',productName:'Huile',quantityBefore:5,quantityCounted:5,quantityDelta:0}
  ], ...overrides
});

test('hydrates remote inventory events and preserves local-only events',()=>{
  const local=[op({id:'local-1'})];
  const merged=mergeStocktakeOperations(local,[op()]);
  assert.deepEqual(merged.map(x=>x.id),['inv-1','local-1']);
});

test('merges identical duplicate events idempotently',()=>{
  assert.equal(mergeStocktakeOperations([op()],[op()]).length,1);
});

test('rejects conflicting duplicate identifiers without overwriting',()=>{
  assert.throws(()=>mergeStocktakeOperations([op()],[op({reason:'Autre motif'})]),/Conflit/);
});

test('rejects malformed lines and incorrect change totals',()=>{
  assert.throws(()=>mergeStocktakeOperations([],[op({lines:[{productId:'p1',productName:'Riz',quantityBefore:1,quantityCounted:3,quantityDelta:2}],countedProductCount:1,changedProductCount:1})]),/Ligne|nombre d’écarts/);
  assert.throws(()=>mergeStocktakeOperations([],[op({changedProductCount:2})]),/nombre d’écarts/);
});

test('rejects duplicate product lines and invalid quantities',()=>{
  const line={productId:'p1',productName:'Riz',quantityBefore:1,quantityCounted:2,quantityDelta:1};
  assert.throws(()=>mergeStocktakeOperations([],[op({lines:[line,line],countedProductCount:2,changedProductCount:2})]),/Ligne/);
  assert.throws(()=>mergeStocktakeOperations([],[op({lines:[{...line,quantityCounted:-1,quantityDelta:-2},{...line,productId:'p2'}]})]),/Ligne/);
});
