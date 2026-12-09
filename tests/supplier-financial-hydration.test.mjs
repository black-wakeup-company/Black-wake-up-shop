import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSupplierFinancialOperations } from '../src/services/supplierFinancialHydration.ts';

const payment = {
  id: 'pay-1', supplierId: 'sup-1', date: '2026-12-09T10:00:00.000Z',
  type: 'payment', amount: 10, currency: 'FC', exchangeRateUsed: 1,
  amountFC: 10, paymentMethod: 'especes', allocations: [], createdBy: 'cashier-local'
};
const ledger = {
  id: 'ledger-1', supplierId: 'sup-1', type: 'payment', sourceId: 'pay-1',
  date: payment.date, currency: 'FC', amount: 10, exchangeRateUsed: 1,
  amountFC: 10, balanceDeltaFC: -10, createdBy: 'cashier-local'
};
const remotePayment = {
  id: 'pay-1', operation: 'payment', supplierId: 'sup-1',
  transaction: payment, ledgerEntries: [ledger],
  createdAt: payment.date, createdBy: 'owner-uid'
};

test('hydrates remote payment and ledger exactly once', () => {
  const once = mergeSupplierFinancialOperations({ payments: [], refunds: [], ledgerEntries: [] }, [remotePayment]);
  const twice = mergeSupplierFinancialOperations(once, [remotePayment]);
  assert.equal(once.payments.length, 1);
  assert.equal(once.ledgerEntries.length, 1);
  assert.deepEqual(twice, once);
});

test('preserves local-only transactions while adding remote records', () => {
  const localOnly = { ...payment, id: 'local-pay', date: '2026-12-08T10:00:00.000Z' };
  const merged = mergeSupplierFinancialOperations(
    { payments: [localOnly], refunds: [], ledgerEntries: [] },
    [remotePayment]
  );
  assert.deepEqual(new Set(merged.payments.map(item => item.id)), new Set(['local-pay', 'pay-1']));
});

test('rejects conflicting transaction identities instead of overwriting', () => {
  const changed = { ...payment, amount: 99 };
  assert.throws(() => mergeSupplierFinancialOperations(
    { payments: [payment], refunds: [], ledgerEntries: [] },
    [{ ...remotePayment, transaction: changed }]
  ), /Conflit financier/);
});

test('rejects duplicate or foreign ledger rows in a remote aggregate', () => {
  const foreign = { ...ledger, supplierId: 'other-supplier' };
  assert.throws(() => mergeSupplierFinancialOperations(
    { payments: [], refunds: [], ledgerEntries: [] },
    [{ ...remotePayment, ledgerEntries: [foreign] }]
  ), /grand livre distante incohérente/);
});

test('rejects an operation whose transaction identity does not match its document', () => {
  assert.throws(() => mergeSupplierFinancialOperations(
    { payments: [], refunds: [], ledgerEntries: [] },
    [{ ...remotePayment, transaction: { ...payment, id: 'another-id' } }]
  ), /Transaction financière distante incohérente/);
});
