import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPurchaseOrderSyncMutation } from '../src/services/purchaseOrderSyncMutation.ts';
import { mergePurchaseOrderOperations } from '../src/services/purchaseOrderHydration.ts';

const order = {
  id: 'PO-1', supplierId: 'supplier-1', supplierName: 'Supplier',
  orderDate: '2026-12-09T10:00:00.000Z', status: 'ordered', currency: 'USD',
  exchangeRateUsed: 2800,
  items: [{ productId: 'p1', productName: 'Product', sku: 'P1', unit: 'piece',
    orderedQuantity: 2, receivedQuantity: 0, unitCost: 10, lineTotal: 20 }],
  subtotal: 20, total: 20, createdAt: '2026-12-09T10:00:00.000Z', createdBy: 'cashier-local'
};
const wrapper = { id: order.id, order, createdAt: order.createdAt, createdBy: 'owner-uid' };

test('builds immutable tenant-scoped purchase order mutation', () => {
  const mutation = buildPurchaseOrderSyncMutation({ storeId: 'store-1', actorUid: 'owner-uid', order });
  assert.equal(mutation.entity, 'purchaseOrderOperations');
  assert.equal(mutation.documentId, order.id);
  assert.equal(mutation.payload.createdBy, 'owner-uid');
  assert.equal(mutation.payload.order.createdBy, 'cashier-local');
});
test('rejects received and malformed order snapshots', () => {
  assert.throws(() => buildPurchaseOrderSyncMutation({ storeId: 'store-1', actorUid: 'owner-uid', order: { ...order, status: 'received' } }), /commandes initiales/);
  assert.throws(() => buildPurchaseOrderSyncMutation({ storeId: 'store-1', actorUid: 'owner-uid', order: { ...order, id: 'bad/id' } }), /Identifiant de commande/);
});
test('hydrates remote purchase orders idempotently', () => {
  const once = mergePurchaseOrderOperations([], [wrapper]);
  assert.deepEqual(mergePurchaseOrderOperations(once, [wrapper]), once);
});
test('preserves local receipt progress when immutable terms match', () => {
  const local = { ...order, status: 'partially_received', items: [{ ...order.items[0], receivedQuantity: 1 }] };
  const merged = mergePurchaseOrderOperations([local], [wrapper]);
  assert.equal(merged[0].status, 'partially_received');
  assert.equal(merged[0].items[0].receivedQuantity, 1);
});
test('rejects conflicting commercial terms', () => {
  assert.throws(() => mergePurchaseOrderOperations([{ ...order, total: 999 }], [wrapper]), /Conflit de commande fournisseur/);
});
