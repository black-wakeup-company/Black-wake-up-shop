import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';

Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange });

const { purchaseReceiptJournal } = await import('../src/services/purchaseReceiptJournal.ts');

const record = (overrides = {}) => ({
  idempotencyKey: 'purchase-receipt:po-1:receipt-1',
  storeId: 'store-1',
  createdAt: '2026-12-08T09:00:00.000Z',
  receipt: { id: 'receipt-1', idempotencyKey: 'purchase-receipt:po-1:receipt-1' },
  order: { id: 'po-1', status: 'partially_received' },
  products: [{ id: 'product-1', stockQuantity: 8 }],
  productsBefore: [{ id: 'product-1', stockQuantity: 6 }],
  ledgerEntry: { id: 'ledger-1', sourceId: 'receipt-1' },
  ...overrides
});

test('persists and replays an identical purchase receipt recovery record idempotently', async () => {
  const item = record();
  await purchaseReceiptJournal.commit(item);
  await purchaseReceiptJournal.commit(item);
  assert.deepEqual(await purchaseReceiptJournal.listPending('store-1'), [item]);
});

test('rejects reuse of an idempotency key for a different receipt intent', async () => {
  await purchaseReceiptJournal.commit(record());
  await assert.rejects(
    purchaseReceiptJournal.commit(record({ receipt: { id: 'receipt-1', idempotencyKey: 'purchase-receipt:po-1:receipt-1', notes: 'different intent' } })),
    /réception différente/
  );
  assert.equal((await purchaseReceiptJournal.listPending('store-1')).length, 1);
});

test('keeps recovery records isolated by store and only completes the matching store', async () => {
  await purchaseReceiptJournal.commit(record());
  assert.deepEqual(await purchaseReceiptJournal.listPending('store-2'), []);
  assert.equal(await purchaseReceiptJournal.complete('store-2', 'purchase-receipt:po-1:receipt-1'), false);
  assert.equal(await purchaseReceiptJournal.complete('store-1', 'purchase-receipt:po-1:receipt-1'), true);
  assert.deepEqual(await purchaseReceiptJournal.listPending('store-1'), []);
});

test('rejects incomplete or inconsistent recovery snapshots', async () => {
  await assert.rejects(purchaseReceiptJournal.commit(record({ products: [] })), /Instantané des produits absent/);
  await assert.rejects(purchaseReceiptJournal.commit(record({
    ledgerEntry: { id: 'ledger-1', sourceId: 'other-receipt' }
  })), /incohérente/);
});
