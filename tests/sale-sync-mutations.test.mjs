import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaleSyncMutations } from '../src/services/saleSyncMutations.ts';

const sale = (overrides = {}) => ({
  id: 'VTE-2026-0042',
  syncId: 'sale-sync-42',
  date: '2026-12-08T10:00:00.000Z',
  cashierName: 'Caisse 1',
  customerName: 'Client comptoir',
  items: [
    { productId: 'p-2', productName: 'Article B', sku: 'B', quantity: 2, purchasePrice: 10, unitPrice: 15, discountPercentage: 0, total: 30 },
    { productId: 'p-1', productName: 'Article A', sku: 'A', quantity: 1, purchasePrice: 5, unitPrice: 8, discountPercentage: 0, total: 8 },
    { productId: 'p-2', productName: 'Article B', sku: 'B', quantity: 3, purchasePrice: 10, unitPrice: 15, discountPercentage: 0, total: 45 }
  ],
  subtotal: 83,
  discountTotal: 0,
  taxTotal: 0,
  total: 83,
  paymentMethod: 'especes',
  paidInCurrency: 'FC',
  exchangeRateUsed: 2850,
  amountReceived: 100,
  changeGiven: 17,
  changeCurrency: 'FC',
  status: 'complete',
  ...overrides
});

test('builds one sale intent and one aggregated stock event per product', () => {
  const mutations = buildSaleSyncMutations(sale(), { storeId: 'store-1', actorUid: 'owner-1' });
  assert.equal(mutations.length, 3);
  assert.equal(mutations[0].entity, 'sales');
  assert.equal(mutations[0].documentId, 'sale-sync-42');
  assert.equal(mutations[0].payload.id, 'VTE-2026-0042');
  assert.equal(mutations[0].payload.syncId, 'sale-sync-42');

  const movements = mutations.slice(1).map(item => item.payload);
  assert.deepEqual(movements.map(item => [item.productId, item.quantityDelta]), [
    ['p-1', -1], ['p-2', -5]
  ]);
  assert.ok(movements.every(item => item.reason === 'sale'
    && item.referenceId === 'sale-sync-42'
    && item.createdBy === 'owner-1'));
});

test('rebuilding the same sale produces stable idempotency and document IDs', () => {
  const first = buildSaleSyncMutations(sale(), { storeId: 'store-1', actorUid: 'owner-1' });
  const second = buildSaleSyncMutations(sale(), { storeId: 'store-1', actorUid: 'owner-1' });
  assert.deepEqual(first, second);
  assert.equal(new Set(first.map(item => item.id)).size, first.length);
});

test('rejects incomplete, refunded, or malformed sales before creating intents', () => {
  const identity = { storeId: 'store-1', actorUid: 'owner-1' };
  assert.throws(() => buildSaleSyncMutations(sale({ syncId: '' }), identity), /Identifiant technique/);
  assert.throws(() => buildSaleSyncMutations(sale({ status: 'refunded' }), identity), /ventes terminées/);
  assert.throws(() => buildSaleSyncMutations(sale({ items: [] }), identity), /sans article/);
  assert.throws(() => buildSaleSyncMutations(sale({
    items: [{ productId: 'p-1', productName: 'A', sku: 'A', quantity: 0, purchasePrice: 1, unitPrice: 2, discountPercentage: 0, total: 0 }]
  }), identity), /Quantité vendue/);
  assert.throws(() => buildSaleSyncMutations(sale(), { storeId: 'store/other', actorUid: 'owner-1' }), /boutique/);
});

test('does not mutate the original sale object', () => {
  const original = sale();
  const snapshot = structuredClone(original);
  buildSaleSyncMutations(original, { storeId: 'store-1', actorUid: 'owner-1' });
  assert.deepEqual(original, snapshot);
});
