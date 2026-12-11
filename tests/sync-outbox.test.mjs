import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSyncRetryDelayMs, syncOutbox } from '../src/services/syncOutbox.ts';

const now = '2026-11-10T12:00:00.000Z';
const mutation = (overrides = {}) => {
  const unique = Math.random().toString(36).slice(2);
  return ({
  id: `test-${unique}`,
  storeId: `boutique-${unique}`,
  entity: 'products',
  operation: 'create',
  documentId: 'product-001',
  payload: { id: 'product-001', name: 'Café' },
  createdAt: now,
  attempts: 0,
  ...overrides
  });
};

test('persists a pending mutation and returns it for its boutique only', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
  assert.deepEqual(await syncOutbox.listPending('boutique-beta'), []);
});

test('replaying the same idempotency key and intent does not duplicate a job', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  await syncOutbox.enqueue({ ...item });
  assert.equal((await syncOutbox.listPending(item.storeId)).filter(x => x.id === item.id).length, 1);
});

test('rejects reusing an idempotency key for a different intent', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  await assert.rejects(
    syncOutbox.enqueue({ ...item, payload: { id: item.documentId, name: 'Autre produit' } }),
    /clé d’idempotence/
  );
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
});

test('persists a permanent conflict as blocked and retains its diagnostic', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  await syncOutbox.recordConflict(item.storeId, item.id, new Error('Conflit de révision'));
  const [blocked] = await syncOutbox.listPending(item.storeId);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.lastError, 'Conflit de révision');
  assert.equal(blocked.attempts, 1);
  assert.equal(blocked.nextAttemptAt, undefined);
});

test('lists blocked conflicts by boutique and only discards an explicitly blocked local intent', async () => {
  const blocked = mutation({ id: 'blocked-conflict', blocked: true, lastError: 'Conflit de révision' });
  const ordinary = mutation({ id: 'ordinary-pending', storeId: blocked.storeId });
  const otherStore = mutation({ id: 'other-store-blocked', blocked: true });
  await syncOutbox.enqueue(blocked);
  await syncOutbox.enqueue(ordinary);
  await syncOutbox.enqueue(otherStore);
  assert.deepEqual(await syncOutbox.listBlocked(blocked.storeId), [blocked]);
  assert.deepEqual(await syncOutbox.listBlocked(otherStore.storeId), [otherStore]);
  assert.equal(await syncOutbox.discardConflict(blocked.storeId, ordinary.id), false);
  assert.equal(await syncOutbox.discardConflict(otherStore.storeId, blocked.id), false);
  assert.equal(await syncOutbox.discardConflict(blocked.storeId, blocked.id), true);
  assert.deepEqual(await syncOutbox.listBlocked(blocked.storeId), []);
  assert.equal((await syncOutbox.listPending(blocked.storeId)).some(item => item.id === ordinary.id), true);
});

test('records failures and removes a job only after acknowledgement', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  await syncOutbox.recordFailure(item.storeId, item.id, new Error('Réseau indisponible'));
  const [failed] = await syncOutbox.listPending(item.storeId);
  assert.equal(failed.attempts, 1);
  assert.equal(failed.lastError, 'Réseau indisponible');
  assert.ok(Date.parse(failed.nextAttemptAt) > Date.now());
  await syncOutbox.acknowledge(item.storeId, item.id);
  assert.equal((await syncOutbox.listPending(item.storeId)).some(x => x.id === item.id), false);
});

test('rejects forbidden operations, malformed payloads and mismatched document targets', async () => {
  await assert.rejects(syncOutbox.enqueue(mutation({ entity: 'stockMovements', operation: 'update' })));
  await assert.rejects(syncOutbox.enqueue(mutation({ entity: 'settings', operation: 'delete' })));
  await assert.rejects(syncOutbox.enqueue(mutation({ payload: [] })));
  await assert.rejects(
    syncOutbox.enqueue(mutation({ documentId: 'product-002' })),
    /document ciblé/
  );
  await assert.rejects(
    syncOutbox.enqueue(mutation({ entity: 'settings', documentId: 'other', payload: { boutiqueName: 'Test' } })),
    /document principal/
  );
});

test('queues stock adjustment operations as create-only immutable events', async () => {
  const item = mutation({
    id: 'stock-adjustment:one', entity: 'stockAdjustmentOperations', operation: 'create',
    documentId: 'stock-adjustment-one',
    payload: { id: 'stock-adjustment-one', productId: 'product-1', productBefore: { id: 'product-1' },
      productAfter: { id: 'product-1' }, movement: { id: 'movement-1' }, createdBy: 'owner-1' }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
  await assert.rejects(syncOutbox.enqueue({ ...item, id: 'stock-adjustment-update', operation: 'update' }));
});

test('queues sale refund operations as create-only immutable events', async () => {
  const item = mutation({
    id: 'sale-refund-create:refund-001',
    entity: 'saleRefundOperations',
    operation: 'create',
    documentId: 'refund-001',
    payload: {
      id: 'refund-001', saleId: 'sale-sync-001',
      saleBefore: { id: 'VTE-2026-0001', syncId: 'sale-sync-001', status: 'complete' },
      saleAfter: { id: 'VTE-2026-0001', syncId: 'sale-sync-001', status: 'refunded' },
      stockMovements: [{ id: 'refund-001-p1' }],
      createdBy: 'uid-1'
    }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
  await assert.rejects(syncOutbox.enqueue({
    ...item, id: 'sale-refund-update:refund-001', operation: 'update'
  }), /interdite/);
});

test('requires a non-negative expected revision for update mutations', async () => {
  const item = mutation({
    id: 'product-update-revision-1',
    operation: 'update',
    expectedRevision: 0,
    payload: { id: 'product-001', name: 'Café modifié' }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
  await assert.rejects(syncOutbox.enqueue(mutation({
    operation: 'update', expectedRevision: -1
  })), /Révision attendue invalide/);
  await assert.rejects(syncOutbox.enqueue(mutation({
    operation: 'update'
  })), /Révision attendue invalide/);
  await assert.rejects(syncOutbox.enqueue(mutation({
    operation: 'create', expectedRevision: 0
  })), /ne s’applique qu’aux modifications/);
});

test('idempotency treats different expected revisions as different update intents', async () => {
  const item = mutation({
    id: 'product-update-idempotency',
    operation: 'update',
    expectedRevision: 2,
    payload: { id: 'product-001', name: 'Version trois' }
  });
  await syncOutbox.enqueue(item);
  await assert.rejects(syncOutbox.enqueue({
    ...item,
    expectedRevision: 3
  }), /clé d’idempotence/);
});

test('uses the technical sync id for sales while preserving the receipt number', async () => {
  const item = mutation({
    entity: 'sales',
    documentId: 'sale-sync-001',
    payload: { id: 'VTE-2026-0042', syncId: 'sale-sync-001', total: 2500 }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
});


test('a different boutique cannot mutate or acknowledge another boutique job', async () => {
  const item = mutation();
  await syncOutbox.enqueue(item);
  await syncOutbox.recordFailure('another-boutique', item.id, new Error('forbidden'));
  let [pending] = await syncOutbox.listPending(item.storeId);
  assert.equal(pending.attempts, 0);
  await syncOutbox.acknowledge('another-boutique', item.id);
  [pending] = await syncOutbox.listPending(item.storeId);
  assert.equal(pending.id, item.id);
});


test('uses capped exponential backoff for repeated synchronization failures', () => {
  assert.equal(getSyncRetryDelayMs(1), 2_000);
  assert.equal(getSyncRetryDelayMs(2), 4_000);
  assert.equal(getSyncRetryDelayMs(3), 8_000);
  assert.equal(getSyncRetryDelayMs(20), 15 * 60 * 1_000);
  assert.throws(() => getSyncRetryDelayMs(0), /tentative/);
});


test('enqueueBatch persists all sale intents atomically and replays the same batch safely', async () => {
  const storeId = `boutique-batch-${Math.random().toString(36).slice(2)}`;
  const sale = mutation({
    id: 'sale-create:batch-1',
    storeId,
    entity: 'sales',
    documentId: 'sale-sync-batch-1',
    payload: { id: 'VTE-2026-0099', syncId: 'sale-sync-batch-1' }
  });
  const movement = mutation({
    id: 'stock-create:movement-batch-1',
    storeId,
    entity: 'stockMovements',
    operation: 'create',
    documentId: 'movement-batch-1',
    payload: { id: 'movement-batch-1', productId: 'p-1', quantityDelta: -2 }
  });

  await syncOutbox.enqueueBatch([sale, movement]);
  await syncOutbox.enqueueBatch([sale, movement]);
  const pending = await syncOutbox.listPending(storeId);
  assert.equal(pending.length, 2);
  assert.deepEqual(new Set(pending.map(item => item.id)), new Set([sale.id, movement.id]));
});

test('enqueueBatch rolls back the entire batch when one idempotency key conflicts', async () => {
  const storeId = `boutique-atomic-${Math.random().toString(36).slice(2)}`;
  const existing = mutation({
    id: 'stock-create:existing',
    storeId,
    entity: 'stockMovements',
    operation: 'create',
    documentId: 'movement-existing',
    payload: { id: 'movement-existing', productId: 'p-1', quantityDelta: -1 }
  });
  await syncOutbox.enqueue(existing);

  const newSale = mutation({
    id: 'sale-create:atomic',
    storeId,
    entity: 'sales',
    documentId: 'sale-sync-atomic',
    payload: { id: 'VTE-2026-0100', syncId: 'sale-sync-atomic' }
  });
  const conflictingMovement = {
    ...existing,
    payload: { id: 'movement-existing', productId: 'p-1', quantityDelta: -9 }
  };

  await assert.rejects(
    syncOutbox.enqueueBatch([newSale, conflictingMovement]),
    /clé d’idempotence/
  );
  const pending = await syncOutbox.listPending(storeId);
  assert.deepEqual(pending.map(item => item.id), [existing.id]);
});

test('validates three-way merge base snapshots only for matching update documents', async () => {
  const item = mutation({
    id: 'product-update-with-base',
    operation: 'update',
    expectedRevision: 1,
    payload: { id: 'product-001', name: 'Nom local' },
    basePayload: { id: 'product-001', name: 'Nom initial', revision: 1 }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);

  await assert.rejects(syncOutbox.enqueue(mutation({
    operation: 'create',
    basePayload: { id: 'product-001', name: 'Nom initial' }
  })), /ne s’applique qu’aux modifications/);

  await assert.rejects(syncOutbox.enqueue(mutation({
    operation: 'update',
    expectedRevision: 1,
    basePayload: { id: 'another-product', name: 'Nom initial' }
  })), /ne correspond pas au document ciblé/);
});

test('idempotency treats different three-way merge base snapshots as different intents', async () => {
  const item = mutation({
    id: 'product-update-base-idempotency',
    operation: 'update',
    expectedRevision: 4,
    payload: { id: 'product-001', name: 'Nom modifié' },
    basePayload: { id: 'product-001', name: 'Nom avant', revision: 4 }
  });
  await syncOutbox.enqueue(item);
  await assert.rejects(syncOutbox.enqueue({
    ...item,
    basePayload: { id: 'product-001', name: 'Autre état initial', revision: 4 }
  }), /clé d’idempotence/);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
});

test('replaces a blocked conflict atomically with a fresh reviewed intent', async () => {
  const blocked = mutation({
    id: 'blocked-product-update',
    operation: 'update',
    expectedRevision: 1,
    payload: { id: 'product-001', name: 'Ancien changement' },
    basePayload: { id: 'product-001', name: 'Base', revision: 1 },
    blocked: true,
    lastError: 'Conflit de révision'
  });
  const replacement = {
    ...blocked,
    id: 'products-update:product-001:0000000003',
    expectedRevision: 2,
    payload: { id: 'product-001', name: 'Changement réconcilié', revision: 3 },
    basePayload: { id: 'product-001', name: 'Version cloud', revision: 2 },
    createdAt: '2026-11-10T12:05:00.000Z',
    attempts: 0,
    blocked: undefined,
    lastError: undefined
  };
  await syncOutbox.enqueue(blocked);
  await syncOutbox.replaceConflict(blocked.storeId, blocked.id, replacement);
  assert.deepEqual(await syncOutbox.listPending(blocked.storeId), [replacement]);
  assert.deepEqual(await syncOutbox.listBlocked(blocked.storeId), []);
});

test('does not discard a blocked intent when atomic replacement cannot be completed', async () => {
  const blocked = mutation({ id: 'blocked-preserved', blocked: true, lastError: 'Conflit' });
  const existing = mutation({ id: 'replacement-already-exists', storeId: blocked.storeId });
  await syncOutbox.enqueue(blocked);
  await syncOutbox.enqueue(existing);

  await assert.rejects(
    syncOutbox.replaceConflict(blocked.storeId, blocked.id, existing),
    /clé d’idempotence existe déjà/
  );
  assert.deepEqual(await syncOutbox.listPending(blocked.storeId), [blocked, existing]);
  await assert.rejects(
    syncOutbox.replaceConflict(blocked.storeId, 'not-blocked', mutation({ storeId: blocked.storeId })),
    /conflit local n’est plus disponible/
  );
  assert.deepEqual(await syncOutbox.listPending(blocked.storeId), [blocked, existing]);
});

test('accepts physical stocktake events as create-only tenant-scoped outbox jobs', async () => {
  const item = mutation({
    id: 'stocktake-job-001',
    entity: 'stocktakeOperations',
    operation: 'create',
    documentId: 'stocktake-001',
    payload: {
      id: 'stocktake-001',
      lines: [{ productId: 'p-1', quantityBefore: 4, quantityCounted: 3, quantityDelta: -1 }],
      stockMovements: [{ id: 'stocktake:stocktake-001:p-1' }],
      createdBy: 'owner-1'
    }
  });
  await syncOutbox.enqueue(item);
  assert.deepEqual(await syncOutbox.listPending(item.storeId), [item]);
  await assert.rejects(syncOutbox.enqueue({ ...item, operation: 'update' }), /interdite/);
});
