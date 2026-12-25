import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeExpenseSnapshots, chooseCashSessionSnapshot } from '../src/services/financialHydration.ts';

const expense = (id, revision, date, title = id) => ({
  id, revision, date, title, category: 'autre', amount: 10, paymentMethod: 'especes'
});
const session = (id, revision, openedAt, status = 'open') => ({
  id, revision, openedAt, openingAmount: 20, cashierName: 'Caissier', status
});

test('merges expense snapshots by revision and sorts newest first', () => {
  const local = [expense('a', 1, '2026-12-25T10:00:00Z', 'local newer'), expense('b', 0, '2026-12-25T08:00:00Z')];
  const remote = [expense('a', 0, '2026-12-25T10:00:00Z', 'remote stale'), expense('c', 0, '2026-12-25T09:00:00Z')];
  const merged = mergeExpenseSnapshots(local, remote);
  assert.deepEqual(merged.map(x => x.id), ['a', 'c', 'b']);
  assert.equal(merged[0].title, 'local newer');
});

test('does not resurrect expenses with pending local deletion', () => {
  const merged = mergeExpenseSnapshots(
    [expense('a', 0, '2026-12-25T10:00:00Z')],
    [expense('a', 0, '2026-12-25T10:00:00Z'), expense('b', 0, '2026-12-25T09:00:00Z')],
    ['a']
  );
  assert.deepEqual(merged.map(x => x.id), ['b']);
});

test('prefers the latest session but preserves a newer local unsynced session', () => {
  const oldRemote = session('old', 0, '2026-12-24T08:00:00Z');
  const localNew = session('local-new', 0, '2026-12-25T08:00:00Z');
  assert.equal(chooseCashSessionSnapshot(localNew, [oldRemote]).id, 'local-new');
  assert.equal(chooseCashSessionSnapshot(null, [oldRemote]).id, 'old');
});

test('prefers a higher local revision for the same cash session', () => {
  const local = session('same', 1, '2026-12-25T08:00:00Z', 'closed');
  const remote = session('same', 0, '2026-12-25T08:00:00Z');
  assert.equal(chooseCashSessionSnapshot(local, [remote]).status, 'closed');
});

test('keeps local session when no remote session exists', () => {
  const local = session('local', 0, '2026-12-25T08:00:00Z');
  assert.equal(chooseCashSessionSnapshot(local, []).id, 'local');
});
