import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCustomerDebtOperations } from '../src/services/customerDebtHydration.ts';

const before = {
  id: 'cust-1', name: 'Client test', phone: '0990000000',
  totalSpent: 500, ordersCount: 2, loyaltyPoints: 100, debtBalance: 300,
  createdAt: '2026-12-01T10:00:00.000Z', revision: 3
};
const after = { ...before, debtBalance: 180, revision: 4 };
const operation = {
  id: 'debt-1', customerId: 'cust-1', amount: 120,
  transaction: {
    id: 'debt-1', customerId: 'cust-1', amount: 120,
    balanceBefore: 300, balanceAfter: 180
  },
  customerBefore: before, customerAfter: after,
  createdAt: '2026-12-09T10:00:00.000Z', createdBy: 'uid-1'
};

test('hydrates the latest customer snapshot without double subtracting the debt', () => {
  const merged = mergeCustomerDebtOperations([before], [operation]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].debtBalance, 180);
  assert.equal(merged[0].revision, 4);
});

test('rejects a same-revision divergent customer snapshot', () => {
  assert.throws(() => mergeCustomerDebtOperations(
    [{ ...after, phone: '0991111111' }], [operation]
  ), /Conflit de révision/);
});
