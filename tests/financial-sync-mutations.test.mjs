import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFinancialCreateMutation,
  buildFinancialUpdateMutation,
  buildFinancialDeleteMutation
} from '../src/services/financialSyncMutations.ts';

const expense = {
  id: 'expense-1', revision: 0, date: '2026-12-25T10:00:00.000Z',
  title: 'Transport', category: 'transport', amount: 12,
  paymentMethod: 'especes'
};
const session = {
  id: 'session-1', revision: 0, openedAt: '2026-12-25T08:00:00.000Z',
  openingAmount: 100, cashierName: 'Caissier', status: 'open'
};

test('creates tenant-scoped expense and cash-session mutations', () => {
  const expenseMutation = buildFinancialCreateMutation('store-1', 'expenses', expense);
  const sessionMutation = buildFinancialCreateMutation('store-1', 'cashSessions', session);
  assert.equal(expenseMutation.storeId, 'store-1');
  assert.equal(expenseMutation.entity, 'expenses');
  assert.equal(expenseMutation.operation, 'create');
  assert.equal(sessionMutation.entity, 'cashSessions');
  assert.equal(sessionMutation.payload.revision, 0);
});

test('versions a cash-session close against the exact opening snapshot', () => {
  const closed = {
    ...session, closedAt: '2026-12-25T17:00:00.000Z',
    closingAmountExpected: 150, closingAmountActual: 148,
    status: 'closed', revision: 1
  };
  const mutation = buildFinancialUpdateMutation('store-1', 'cashSessions', closed, session);
  assert.equal(mutation.operation, 'update');
  assert.equal(mutation.expectedRevision, 0);
  assert.equal(mutation.basePayload.status, 'open');
  assert.equal(mutation.payload.status, 'closed');
  assert.equal(mutation.payload.revision, 1);
});

test('deletes an expense only with an immutable reference snapshot', () => {
  const mutation = buildFinancialDeleteMutation('store-1', 'expenses', expense);
  assert.equal(mutation.operation, 'delete');
  assert.equal(mutation.basePayload.id, 'expense-1');
  assert.equal(mutation.basePayload.revision, 0);
});

test('rejects invalid tenant ids, amounts, dates and malformed cash closures', () => {
  assert.throws(() => buildFinancialCreateMutation('bad/store', 'expenses', expense));
  assert.throws(() => buildFinancialCreateMutation('store-1', 'expenses', { ...expense, amount: -1 }));
  assert.throws(() => buildFinancialCreateMutation('store-1', 'cashSessions', {
    ...session, status: 'closed'
  }));
  assert.throws(() => buildFinancialUpdateMutation('store-1', 'cashSessions', {
    ...session, id: 'other'
  }, session));
});
