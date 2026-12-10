import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncOutbox } from '../src/services/syncOutbox.ts';

const makeRefund = (storeId = `store-${Math.random().toString(36).slice(2)}`) => {
  const refundId = `refund-${Math.random().toString(36).slice(2)}`;
  const saleId = `sale-${Math.random().toString(36).slice(2)}`;
  const mutation = {
    id: `sale-refund-create:${refundId}`, storeId,
    entity: 'saleRefundOperations', operation: 'create',
    documentId: refundId,
    payload: {
      id: refundId, saleId,
      saleBefore: { id: saleId, status: 'complete' },
      saleAfter: { id: saleId, status: 'refunded' },
      stockMovements: [{ id: `movement-${refundId}` }],
      createdBy: 'uid-1'
    },
    createdAt: '2026-12-10T10:00:00.000Z', attempts: 0
  };
  const record = {
    refundId, saleId, storeId, createdAt: mutation.createdAt,
    products: [{ id: 'p1', stockQuantity: 5 }],
    customers: [{ id: 'c1', totalSpent: 0 }],
    sales: [{ id: saleId, status: 'refunded' }]
  };
  return { mutation, record };
};

test('commits refund snapshot and remote intent atomically', async () => {
  const { mutation, record } = makeRefund();
  await syncOutbox.commitSaleRefund(mutation, record);
  assert.deepEqual(await syncOutbox.listPendingSaleRefunds(record.storeId), [record]);
  assert.deepEqual(await syncOutbox.listPending(record.storeId), [mutation]);
});

test('replays an identical refund commit idempotently', async () => {
  const { mutation, record } = makeRefund();
  await syncOutbox.commitSaleRefund(mutation, record);
  await syncOutbox.commitSaleRefund(mutation, record);
  assert.deepEqual(await syncOutbox.listPendingSaleRefunds(record.storeId), [record]);
  assert.deepEqual(await syncOutbox.listPending(record.storeId), [mutation]);
});

test('rejects a conflicting recovery snapshot for the same refund', async () => {
  const { mutation, record } = makeRefund();
  await syncOutbox.commitSaleRefund(mutation, record);
  await assert.rejects(syncOutbox.commitSaleRefund(mutation, {
    ...record, products: [{ id: 'p1', stockQuantity: 999 }]
  }), /journal différent/);
  assert.deepEqual(await syncOutbox.listPendingSaleRefunds(record.storeId), [record]);
});

test('refund journal cleanup is scoped to its boutique', async () => {
  const { mutation, record } = makeRefund();
  await syncOutbox.commitSaleRefund(mutation, record);
  await syncOutbox.completeSaleRefund('another-store', record.refundId);
  assert.deepEqual(await syncOutbox.listPendingSaleRefunds(record.storeId), [record]);
  await syncOutbox.completeSaleRefund(record.storeId, record.refundId);
  assert.deepEqual(await syncOutbox.listPendingSaleRefunds(record.storeId), []);
  assert.deepEqual(await syncOutbox.listPending(record.storeId), [mutation]);
});

test('rejects incomplete refund recovery snapshots', async () => {
  const { mutation, record } = makeRefund();
  await assert.rejects(syncOutbox.commitSaleRefund(mutation, {
    ...record, sales: null
  }), /invalide ou incomplet/);
});
