import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncOutbox } from '../src/services/syncOutbox.ts';

const unique = () => Math.random().toString(36).slice(2);
const makeSaleCommit = (storeId = `store-${unique()}`, syncId = `sale-${unique()}`) => {
  const sale = { id: 'VTE-2026-0101', syncId, status: 'complete' };
  const mutations = [
    {
      id: `sale-create:${syncId}`,
      storeId,
      entity: 'sales',
      operation: 'create',
      documentId: syncId,
      payload: sale,
      createdAt: '2026-12-08T10:00:00.000Z',
      attempts: 0
    },
    {
      id: `stock-create:movement-${syncId}`,
      storeId,
      entity: 'stockMovements',
      operation: 'create',
      documentId: `movement-${syncId}`,
      payload: { id: `movement-${syncId}`, productId: 'p-1', quantityDelta: -2 },
      createdAt: '2026-12-08T10:00:00.000Z',
      attempts: 0
    }
  ];
  const record = {
    syncId,
    storeId,
    createdAt: '2026-12-08T10:00:00.000Z',
    sale,
    products: [{ id: 'p-1', stockQuantity: 8 }],
    customers: [{ id: 'c-1', totalSpent: 16 }],
    sales: [sale]
  };
  return { mutations, record };
};

test('commits sale recovery snapshot and all sync intents atomically', async () => {
  const { mutations, record } = makeSaleCommit();
  await syncOutbox.commitSale(mutations, record);

  const journal = await syncOutbox.listPendingSaleCommits(record.storeId);
  const pending = await syncOutbox.listPending(record.storeId);
  assert.deepEqual(journal, [record]);
  assert.equal(pending.length, 2);
  assert.ok(pending.some(item => item.entity === 'sales' && item.documentId === record.syncId));
  assert.ok(pending.some(item => item.entity === 'stockMovements'));
});

test('replaying an identical sale commit is idempotent', async () => {
  const { mutations, record } = makeSaleCommit();
  await syncOutbox.commitSale(mutations, record);
  await syncOutbox.commitSale(mutations, record);

  assert.deepEqual(await syncOutbox.listPendingSaleCommits(record.storeId), [record]);
  assert.equal((await syncOutbox.listPending(record.storeId)).length, 2);
});

test('rejects a conflicting journal for an existing sale identity', async () => {
  const { mutations, record } = makeSaleCommit();
  await syncOutbox.commitSale(mutations, record);
  const conflicting = { ...record, products: [{ id: 'p-1', stockQuantity: 999 }] };

  await assert.rejects(syncOutbox.commitSale(mutations, conflicting), /journal différent/);
  assert.deepEqual(await syncOutbox.listPendingSaleCommits(record.storeId), [record]);
});

test('sale journal cleanup is scoped to its boutique and can be replayed after local recovery', async () => {
  const { mutations, record } = makeSaleCommit();
  await syncOutbox.commitSale(mutations, record);

  await syncOutbox.completeSaleCommit('another-store', record.syncId);
  assert.deepEqual(await syncOutbox.listPendingSaleCommits(record.storeId), [record]);

  // Simulates successful idempotent replay of the journal snapshot into local storage.
  await syncOutbox.completeSaleCommit(record.storeId, record.syncId);
  assert.deepEqual(await syncOutbox.listPendingSaleCommits(record.storeId), []);
  assert.equal((await syncOutbox.listPending(record.storeId)).length, 2);
});

test('rejects a sale journal when its recovery snapshot is incomplete', async () => {
  const { mutations, record } = makeSaleCommit();
  await assert.rejects(
    syncOutbox.commitSale(mutations, { ...record, products: null }),
    /Instantané local incomplet/
  );
});
