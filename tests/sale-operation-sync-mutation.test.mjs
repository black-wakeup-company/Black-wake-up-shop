import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaleOperationMutation } from '../src/services/saleOperationSyncMutation.ts';

const baseSale = (overrides = {}) => ({
  id: 'VTE-2026-0042', syncId: 'sale-sync-42',
  date: '2026-12-09T10:00:00.000Z', cashierName: 'Caisse 1',
  customerName: 'Client comptoir',
  items: [
    { productId: 'p-2', productName: 'B', sku: 'B', quantity: 2, purchasePrice: 10, unitPrice: 15, discountPercentage: 0, total: 30 },
    { productId: 'p-1', productName: 'A', sku: 'A', quantity: 1, purchasePrice: 5, unitPrice: 8, discountPercentage: 0, total: 8 },
    { productId: 'p-2', productName: 'B', sku: 'B', quantity: 3, purchasePrice: 10, unitPrice: 15, discountPercentage: 0, total: 45 }
  ],
  subtotal: 83, discountTotal: 0, taxTotal: 0, total: 83,
  paymentMethod: 'especes', paidInCurrency: 'FC', exchangeRateUsed: 2850,
  amountReceived: 100, changeGiven: 17, changeCurrency: 'FC', status: 'complete',
  ...overrides
});
const customer = (overrides = {}) => ({
  id: 'customer-1', name: 'Client', phone: '+243000000000',
  totalSpent: 100, ordersCount: 2, loyaltyPoints: 20, debtBalance: 30,
  createdAt: '2026-01-01T00:00:00.000Z', revision: 4, ...overrides
});
const identity = { storeId: 'store-1', actorUid: 'cashier-1' };
const stockBefore = () => [
  { id: 'p-1', name: 'A', stockQuantity: 10, revision: 0 },
  { id: 'p-2', name: 'B', stockQuantity: 10, revision: 0 }
];
const stockAfter = (operationId = 'sale-sync-42') => [
  { id: 'p-1', name: 'A', stockQuantity: 9, revision: 1, lastStockOperationId: operationId },
  { id: 'p-2', name: 'B', stockQuantity: 5, revision: 1, lastStockOperationId: operationId }
];

test('builds one immutable sale operation with aggregated stock movements', () => {
  const mutation = buildSaleOperationMutation({ ...identity, sale: baseSale(), productsBefore: stockBefore(), productsAfter: stockAfter() });
  assert.equal(mutation.entity, 'saleOperations');
  assert.equal(mutation.documentId, 'sale-sync-42');
  assert.equal(mutation.payload.sale.id, 'VTE-2026-0042');
  assert.deepEqual(mutation.payload.stockMovements.map(item => [item.productId, item.quantityDelta]), [
    ['p-1', -1], ['p-2', -5]
  ]);
  assert.equal(mutation.payload.createdBy, 'cashier-1');
  assert.deepEqual(mutation.payload.stockDeltas, { 'p-1': -1, 'p-2': -5 });
});

test('includes customer before/after snapshots and validates credit debt delta', () => {
  const before = customer();
  const after = customer({
    totalSpent: 183, ordersCount: 3, loyaltyPoints: 36,
    debtBalance: 113, revision: 5
  });
  const mutation = buildSaleOperationMutation({
    ...identity,
    sale: baseSale({ paymentMethod: 'credit', customerId: before.id, customerName: before.name, amountReceived: 0 }),
    customerBefore: before,
    customerAfter: after, productsBefore: stockBefore(), productsAfter: stockAfter()
  });
  assert.equal(mutation.payload.customerBefore.revision, 4);
  assert.equal(mutation.payload.customerAfter.revision, 5);
  assert.equal(mutation.payload.customerAfter.debtBalance, 113);
});

test('rejects credit sales without customer and inconsistent customer revisions', () => {
  assert.throws(() => buildSaleOperationMutation({
    ...identity, sale: baseSale({ paymentMethod: 'credit' })
  }), /associée à un client/);
  const before = customer();
  assert.throws(() => buildSaleOperationMutation({
    ...identity,
    sale: baseSale({ paymentMethod: 'credit', customerId: before.id }),
    customerBefore: before,
    customerAfter: customer({ revision: 7, totalSpent: 183, ordersCount: 3, loyaltyPoints: 36, debtBalance: 113 })
  }), /ne correspond pas/);
});

test('rebuilding the same operation is deterministic and does not mutate inputs', () => {
  const sale = baseSale();
  const snapshot = structuredClone(sale);
  const first = buildSaleOperationMutation({ ...identity, sale });
  const second = buildSaleOperationMutation({ ...identity, sale });
  assert.deepEqual(first, second);
  assert.deepEqual(sale, snapshot);
});
