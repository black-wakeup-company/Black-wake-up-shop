import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncCoordinator } from '../src/services/syncCoordinator.ts';

const actor = (overrides = {}) => ({
  uid: 'owner-1', emailVerified: true, storeId: 'store-1',
  role: 'owner', active: true, ...overrides
});
const job = (overrides = {}) => ({
  id: 'job-1', storeId: 'store-1', entity: 'products', operation: 'create',
  documentId: 'product-1', payload: { id: 'product-1' },
  createdAt: '2026-11-10T12:00:00.000Z', attempts: 0, ...overrides
});
const harness = (jobs, apply = async () => {}, getActor = async () => actor()) => {
  const state = { pending: [...jobs], failures: [], conflicts: [], acknowledged: [] };
  const outbox = {
    async listPending(storeId) { return state.pending.filter(item => item.storeId === storeId); },
    async recordFailure(storeId, id, error) { state.failures.push({ storeId, id, message: String(error) }); },
    async recordConflict(storeId, id, error) {
      state.conflicts.push({ storeId, id, message: String(error) });
      state.pending = state.pending.map(item => item.id === id ? { ...item, blocked: true } : item);
    },
    async acknowledge(storeId, id) {
      state.acknowledged.push({ storeId, id });
      state.pending = state.pending.filter(item => !(item.storeId === storeId && item.id === id));
    }
  };
  return { state, coordinator: createSyncCoordinator(getActor, { apply }, outbox) };
};

test('applies and acknowledges a permitted mutation only after adapter success', async () => {
  const seen = [];
  const { state, coordinator } = harness([job()], async (mutation, currentActor) => seen.push([mutation.id, currentActor.uid]));
  const result = await coordinator.synchronize('store-1');
  assert.deepEqual(result, { processed: 1, acknowledged: 1, failed: 0, skipped: 0, conflicts: 0 });
  assert.deepEqual(seen, [['job-1', 'owner-1']]);
  assert.equal(state.pending.length, 0);
});

test('retains a mutation when remote adapter fails', async () => {
  const { state, coordinator } = harness([job()], async () => { throw new Error('network down'); });
  const result = await coordinator.synchronize('store-1');
  assert.equal(result.failed, 1);
  assert.equal(state.pending.length, 1);
  assert.match(state.failures[0].message, /network down/);
});

test('blocks stale revision conflicts instead of retrying them forever', async () => {
  let writes = 0;
  const staleUpdate = job({
    operation: 'update',
    expectedRevision: 1,
    payload: { id: 'product-1', name: 'Stale edit' }
  });
  const { state, coordinator } = harness([staleUpdate], async () => {
    writes += 1;
    throw new Error('Conflit de révision : version distante 2, version attendue 1.');
  });
  const first = await coordinator.synchronize('store-1');
  assert.equal(first.failed, 1);
  assert.equal(first.conflicts, 1);
  assert.equal(state.conflicts.length, 1);
  assert.equal(state.pending[0].blocked, true);

  const second = await coordinator.synchronize('store-1');
  assert.equal(second.processed, 0);
  assert.equal(second.skipped, 1);
  assert.equal(writes, 1);
});

test('refuses unverified, inactive, or cross-store actors before writing', async () => {
  for (const identity of [{ emailVerified: false }, { active: false }, { storeId: 'other-store' }]) {
    let writes = 0;
    const { coordinator } = harness([job()], async () => { writes += 1; }, async () => actor(identity));
    await assert.rejects(coordinator.synchronize('store-1'));
    assert.equal(writes, 0);
  }
});

test('enforces employee permissions and append-only stock movements', async () => {
  const cashierExpense = job({ entity: 'expenses' });
  const cashierMovement = job({ id: 'movement-job-1', entity: 'stockMovements', documentId: 'move-1', payload: { id: 'move-1' } });
  let writes = 0;
  const { state, coordinator } = harness([cashierExpense, cashierMovement], async () => { writes += 1; }, async () => actor({ role: 'cashier' }));
  const result = await coordinator.synchronize('store-1');
  assert.equal(writes, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.acknowledged, 1);
  assert.equal(state.pending.length, 1);
});


test('restricts supplier creation and updates to owner and manager roles', async () => {
  const supplierCreate = job({
    id: 'supplier-create-job',
    entity: 'suppliers',
    documentId: 'supplier-1',
    payload: { id: 'supplier-1', name: 'Grossiste' }
  });
  let cashierWrites = 0;
  const cashier = harness([supplierCreate], async () => { cashierWrites += 1; }, async () => actor({ role: 'cashier' }));
  const cashierResult = await cashier.coordinator.synchronize('store-1');
  assert.equal(cashierWrites, 0);
  assert.equal(cashierResult.failed, 1);
  assert.equal(cashier.state.pending.length, 1);

  let managerWrites = 0;
  const manager = harness([supplierCreate], async () => { managerWrites += 1; }, async () => actor({ role: 'manager' }));
  const managerResult = await manager.coordinator.synchronize('store-1');
  assert.equal(managerWrites, 1);
  assert.equal(managerResult.acknowledged, 1);
});

test('allows stock adjustment operations for owners and managers but blocks cashiers', async () => {
  const adjustment = job({
    id: 'stock-adjustment-job', entity: 'stockAdjustmentOperations',
    documentId: 'stock-adjustment-1',
    payload: { id: 'stock-adjustment-1', productId: 'product-1', productBefore: { id: 'product-1' },
      productAfter: { id: 'product-1' }, movement: { id: 'movement-1' }, createdBy: 'owner-1' }
  });
  let ownerWrites = 0;
  const owner = harness([adjustment], async () => { ownerWrites += 1; });
  const ownerResult = await owner.coordinator.synchronize('store-1');
  assert.equal(ownerWrites, 1);
  assert.equal(ownerResult.acknowledged, 1);

  let managerWrites = 0;
  const manager = harness([adjustment], async () => { managerWrites += 1; }, async () => actor({ role: 'manager' }));
  const managerResult = await manager.coordinator.synchronize('store-1');
  assert.equal(managerWrites, 1);
  assert.equal(managerResult.acknowledged, 1);

  let cashierWrites = 0;
  const cashier = harness([adjustment], async () => { cashierWrites += 1; }, async () => actor({ role: 'cashier' }));
  const cashierResult = await cashier.coordinator.synchronize('store-1');
  assert.equal(cashierWrites, 0);
  assert.equal(cashierResult.failed, 1);
  assert.equal(cashier.state.pending.length, 1);
});

test('rechecks the active identity between queued writes', async () => {
  let calls = 0;
  const { state, coordinator } = harness([job(), job({ id: 'job-2', documentId: 'product-2', payload: { id: 'product-2' } })],
    async () => {},
    async () => (++calls === 1 ? actor() : actor({ storeId: 'other-store' })));
  const result = await coordinator.synchronize('store-1');
  assert.equal(result.acknowledged, 0);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(state.pending.length, 2);
});

test('coalesces concurrent sync requests for the same boutique', async () => {
  let applyCalls = 0;
  let releaseApply;
  let signalApplyStarted;
  const applyGate = new Promise(resolve => { releaseApply = resolve; });
  const applyStarted = new Promise(resolve => { signalApplyStarted = resolve; });
  const { state, coordinator } = harness([job()], async () => {
    applyCalls += 1;
    signalApplyStarted();
    await applyGate;
  });

  const first = coordinator.synchronize('store-1');
  const second = coordinator.synchronize('store-1');
  assert.equal(first, second);
  await applyStarted;
  assert.equal(applyCalls, 1);

  releaseApply();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.deepEqual(firstResult, { processed: 1, acknowledged: 1, failed: 0, skipped: 0, conflicts: 0 });
  assert.deepEqual(secondResult, firstResult);
  assert.equal(applyCalls, 1);
  assert.equal(state.pending.length, 0);
});

test('separate coordinator instances serialize the same boutique through a shared lock', async () => {
  const state = { pending: [job()], failures: [], acknowledged: [] };
  const tails = new Map();
  const lock = {
    async runExclusive(name, task) {
      const previous = tails.get(name) ?? Promise.resolve();
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const tail = previous.then(() => gate);
      tails.set(name, tail);
      await previous;
      try {
        return await task();
      } finally {
        release();
        if (tails.get(name) === tail) tails.delete(name);
      }
    }
  };
  const outbox = {
    async listPending(storeId) { return state.pending.filter(item => item.storeId === storeId); },
    async recordFailure(storeId, id, error) { state.failures.push({ storeId, id, message: String(error) }); },
    async recordConflict(storeId, id, error) { state.conflicts.push({ storeId, id, message: String(error) }); },
    async acknowledge(storeId, id) {
      state.acknowledged.push({ storeId, id });
      state.pending = state.pending.filter(item => !(item.storeId === storeId && item.id === id));
    }
  };

  let applyCalls = 0;
  let releaseApply;
  let signalApplyStarted;
  const applyGate = new Promise(resolve => { releaseApply = resolve; });
  const applyStarted = new Promise(resolve => { signalApplyStarted = resolve; });
  const adapter = {
    async apply() {
      applyCalls += 1;
      signalApplyStarted();
      await applyGate;
    }
  };
  const firstCoordinator = createSyncCoordinator(async () => actor(), adapter, outbox, lock);
  const secondCoordinator = createSyncCoordinator(async () => actor(), adapter, outbox, lock);

  const first = firstCoordinator.synchronize('store-1');
  const second = secondCoordinator.synchronize('store-1');
  await applyStarted;
  assert.equal(applyCalls, 1);

  releaseApply();
  const results = await Promise.all([first, second]);
  assert.equal(applyCalls, 1);
  assert.equal(state.pending.length, 0);
  assert.equal(results[0].acknowledged + results[1].acknowledged, 1);
});


test('does not retry a failed mutation before its persisted retry time', async () => {
  let writes = 0;
  const deferred = job({ nextAttemptAt: new Date(Date.now() + 60_000).toISOString() });
  const { state, coordinator } = harness([deferred], async () => { writes += 1; });
  const result = await coordinator.synchronize('store-1');
  assert.deepEqual(result, { processed: 0, acknowledged: 0, failed: 0, skipped: 1, conflicts: 0 });
  assert.equal(writes, 0);
  assert.equal(state.pending.length, 1);
});


test('enforces financial collection roles: cashier can open cash, only owner deletes expenses', async () => {
  const cashCreate = job({ id: 'cash-open', entity: 'cashSessions', documentId: 'session-1' });
  let cashierWrites = 0;
  const cashier = harness([cashCreate], async () => { cashierWrites += 1; }, async () => actor({ role: 'cashier' }));
  const cashierResult = await cashier.coordinator.synchronize('store-1');
  assert.equal(cashierResult.acknowledged, 1);
  assert.equal(cashierWrites, 1);

  const expenseDelete = job({
    id: 'expense-delete', entity: 'expenses', operation: 'delete',
    documentId: 'expense-1', payload: undefined,
    basePayload: { id: 'expense-1', amount: 5 }
  });
  let managerWrites = 0;
  const manager = harness([expenseDelete], async () => { managerWrites += 1; }, async () => actor({ role: 'manager' }));
  const managerResult = await manager.coordinator.synchronize('store-1');
  assert.equal(managerResult.failed, 1);
  assert.equal(managerWrites, 0);

  let ownerWrites = 0;
  const owner = harness([expenseDelete], async () => { ownerWrites += 1; }, async () => actor());
  const ownerResult = await owner.coordinator.synchronize('store-1');
  assert.equal(ownerResult.acknowledged, 1);
  assert.equal(ownerWrites, 1);
});
