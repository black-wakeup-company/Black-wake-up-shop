import test from 'node:test';
import assert from 'node:assert/strict';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';

Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB });
Object.defineProperty(globalThis, 'IDBKeyRange', { configurable: true, value: IDBKeyRange });

const { supplierFinancialJournal } = await import('../src/services/supplierFinancialJournal.ts');

const record = (overrides = {}) => ({
  idempotencyKey: 'payment-1',
  storeId: 'store-1',
  operation: 'payment',
  createdAt: '2026-12-09T12:00:00.000Z',
  transaction: { id: 'payment-1', amount: 25000 },
  ledgerEntries: [{ id: 'ledger-1', sourceId: 'payment-1', balanceDeltaFC: -25000 }],
  ...overrides
});

test('persists an operation and replays it idempotently', async () => {
  const item = record();
  await supplierFinancialJournal.commit(item);
  await supplierFinancialJournal.commit(item);
  assert.deepEqual(await supplierFinancialJournal.listPending('store-1'), [item]);
});

test('rejects reuse of an idempotency key for a different operation', async () => {
  await supplierFinancialJournal.commit(record());
  await assert.rejects(
    supplierFinancialJournal.commit(record({ transaction: { id: 'payment-1', amount: 90000 } })),
    /autre opération/
  );
});

test('isolates recovery records by store and only completes the matching store', async () => {
  await supplierFinancialJournal.commit(record());
  assert.deepEqual(await supplierFinancialJournal.listPending('store-2'), []);
  assert.equal(await supplierFinancialJournal.complete('store-2', 'payment-1'), false);
  assert.equal(await supplierFinancialJournal.complete('store-1', 'payment-1'), true);
  assert.deepEqual(await supplierFinancialJournal.listPending('store-1'), []);
});

test('rejects incomplete or inconsistent financial snapshots', async () => {
  await assert.rejects(supplierFinancialJournal.commit(record({ ledgerEntries: [] })), /absentes ou invalides/);
  await assert.rejects(supplierFinancialJournal.commit(record({
    ledgerEntries: [{ id: 'ledger-1', sourceId: 'other-payment' }]
  })), /ne correspondent pas/);
  await assert.rejects(supplierFinancialJournal.commit(record({
    transaction: { id: 'different-id' }
  })), /incohérent/);
});
