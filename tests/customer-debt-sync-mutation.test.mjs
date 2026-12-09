import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCustomerDebtSyncMutation } from '../src/services/customerDebtSyncMutation.ts';

const before = {
  id: 'cust-1', name: 'Client test', phone: '0990000000',
  totalSpent: 500, ordersCount: 2, loyaltyPoints: 100, debtBalance: 300,
  createdAt: '2026-12-01T10:00:00.000Z', revision: 3
};
const after = { ...before, debtBalance: 180, revision: 4 };

test('builds an immutable debt settlement with exact before/after balances', () => {
  const mutation = buildCustomerDebtSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', settlementId: 'debt-1',
    amount: 120, date: '2026-12-09T10:00:00.000Z', cashierName: 'Caissier',
    customerBefore: before, customerAfter: after
  });
  assert.equal(mutation.entity, 'customerDebtOperations');
  assert.equal(mutation.operation, 'create');
  assert.equal(mutation.payload.customerBefore.debtBalance, 300);
  assert.equal(mutation.payload.customerAfter.debtBalance, 180);
  assert.equal(mutation.payload.transaction.balanceAfter, 180);
});

test('rejects a settlement larger than the customer debt', () => {
  assert.throws(() => buildCustomerDebtSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', settlementId: 'debt-2',
    amount: 301, date: '2026-12-09T10:00:00.000Z', cashierName: 'Caissier',
    customerBefore: before, customerAfter: { ...before, debtBalance: 0, revision: 4 }
  }), /ne pas dépasser/);
});

test('rejects a customer snapshot that changes unrelated customer data', () => {
  assert.throws(() => buildCustomerDebtSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', settlementId: 'debt-3',
    amount: 120, date: '2026-12-09T10:00:00.000Z', cashierName: 'Caissier',
    customerBefore: before, customerAfter: { ...after, name: 'Nom modifié' }
  }), /ne correspond pas/);
});
