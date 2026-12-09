import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPurchaseReceiptSyncMutation } from '../src/services/purchaseReceiptSyncMutation.ts';
import { mergePurchaseReceiptOperations } from '../src/services/purchaseReceiptHydration.ts';

const product={id:'p1',name:'Product',stockQuantity:12,purchasePrice:10,revision:2};
const order={id:'po1',supplierId:'s1',status:'partially_received',items:[{productId:'p1',orderedQuantity:20,receivedQuantity:2}],exchangeRateUsed:2800};
const receipt={id:'r1',idempotencyKey:'purchase-receipt:po1:one',purchaseOrderId:'po1',supplierId:'s1',receivedAt:'2026-12-09T10:00:00.000Z',items:[{productId:'p1',quantityReceived:2,unitCostFC:10,lineTotalFC:20}]};
const ledgerEntry={id:'goods-received:r1',sourceId:'r1',supplierId:'s1',purchaseOrderId:'po1'};
const wrapper={id:receipt.idempotencyKey,idempotencyKey:receipt.idempotencyKey,receipt,order,products:[product],ledgerEntry,createdAt:receipt.receivedAt,createdBy:'owner'};
test('builds immutable tenant receipt operation with actor UID',()=>{
 const m=buildPurchaseReceiptSyncMutation({storeId:'store1',actorUid:'owner',receipt,order,products:[product],ledgerEntry});
 assert.equal(m.entity,'purchaseReceiptOperations'); assert.equal(m.documentId,receipt.idempotencyKey);
 assert.equal(m.payload.createdBy,'owner');
});
test('rejects malformed receipt aggregates',()=>{
 assert.throws(()=>buildPurchaseReceiptSyncMutation({storeId:'store1',actorUid:'owner',receipt:{...receipt,items:[]},order,products:[product],ledgerEntry}));
});
test('hydrates receipt idempotently and merges stock/order once',()=>{
 const base={products:[],orders:[],receipts:[],ledger:[]};
 const once=mergePurchaseReceiptOperations(base,[wrapper]);
 const twice=mergePurchaseReceiptOperations(once,[wrapper]);
 assert.deepEqual(twice,once); assert.equal(twice.products[0].stockQuantity,12);
 assert.equal(twice.receipts.length,1); assert.equal(twice.ledger.length,1);
});
test('rejects stock revision conflicts',()=>{
 const local={...product,stockQuantity:99};
 assert.throws(()=>mergePurchaseReceiptOperations({products:[local],orders:[],receipts:[],ledger:[]},[wrapper]),/Conflit de stock/);
});
