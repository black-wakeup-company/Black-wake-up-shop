import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPurchaseReceiptSyncMutation } from '../src/services/purchaseReceiptSyncMutation.ts';
import { mergePurchaseReceiptOperations } from '../src/services/purchaseReceiptHydration.ts';
const beforeProduct={id:'p1',name:'Product',stockQuantity:10,purchasePrice:10,revision:1};
const product={...beforeProduct,stockQuantity:12,revision:2,lastStockOperationId:'purchase-receipt:po1:one'};
const order={id:'po1',supplierId:'s1',status:'partially_received',items:[{productId:'p1',orderedQuantity:20,receivedQuantity:2}],exchangeRateUsed:2800};
const receipt={id:'r1',idempotencyKey:'purchase-receipt:po1:one',purchaseOrderId:'po1',supplierId:'s1',receivedAt:'2026-12-09T10:00:00.000Z',items:[{productId:'p1',quantityReceived:2,unitCostFC:10,lineTotalFC:20}]};
const ledgerEntry={id:'goods-received:r1',sourceId:'r1',supplierId:'s1',purchaseOrderId:'po1'};
const wrapper={id:receipt.idempotencyKey,idempotencyKey:receipt.idempotencyKey,receipt,order,products:[product],
 productsBefore:{p1:beforeProduct},productsAfter:{p1:product},stockDeltas:{p1:2},
 stockMovements:[{id:'restock:purchase-receipt:po1:one:p1',productId:'p1',quantityDelta:2,reason:'restock',referenceId:'r1',createdAt:receipt.receivedAt,createdBy:'owner'}],
 ledgerEntry,createdAt:receipt.receivedAt,createdBy:'owner'};
const build=(overrides={})=>buildPurchaseReceiptSyncMutation({storeId:'store1',actorUid:'owner',receipt,order,products:[product],productsBefore:[beforeProduct],ledgerEntry,...overrides});
test('builds immutable tenant receipt operation with atomic stock snapshots and restock movement',()=>{
 const m=build(); assert.equal(m.entity,'purchaseReceiptOperations'); assert.equal(m.documentId,receipt.idempotencyKey);
 assert.equal(m.payload.createdBy,'owner'); assert.deepEqual(m.payload.stockDeltas,{p1:2});
 assert.equal(m.payload.productsBefore.p1.stockQuantity,10); assert.equal(m.payload.productsAfter.p1.stockQuantity,12);
 assert.equal(m.payload.stockMovements[0].reason,'restock');
});
test('rejects malformed receipt aggregates',()=>{assert.throws(()=>build({receipt:{...receipt,items:[]}}));});
test('rejects product snapshots with incorrect stock arithmetic',()=>{assert.throws(()=>build({products:[{...product,stockQuantity:13}]}),/Instantané de stock incohérent/);});
test('hydrates receipt idempotently and merges stock/order once',()=>{
 const base={products:[],orders:[],receipts:[],ledger:[]}; const once=mergePurchaseReceiptOperations(base,[wrapper]);
 const twice=mergePurchaseReceiptOperations(once,[wrapper]); assert.deepEqual(twice,once);
 assert.equal(twice.products[0].stockQuantity,12); assert.equal(twice.receipts.length,1); assert.equal(twice.ledger.length,1);
});
test('rejects stock revision conflicts',()=>{const local={...product,stockQuantity:99};
 assert.throws(()=>mergePurchaseReceiptOperations({products:[local],orders:[],receipts:[],ledger:[]},[wrapper]),/Conflit de stock/);});
