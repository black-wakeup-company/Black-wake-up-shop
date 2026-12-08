import test from 'node:test';
import assert from 'node:assert/strict';
import { planSupplierPayment } from '../src/services/supplierPaymentPlanner.ts';

const supplier = { id: 's-1', name: 'Fournisseur', phone: '', active: true, createdAt: '2026-12-01T00:00:00.000Z' };
const base = {
  supplier, amount: 100, currency: 'USD', exchangeRateUsed: 2800,
  paymentMethod: 'especes', allocations: [{ purchaseOrderId: 'po-1', amount: 200000 }],
  outstandingByOrder: { 'po-1': 300000 }, paymentId: 'pay-1',
  date: '2026-12-08T12:00:00.000Z', createdBy: 'admin-1'
};

test('creates payment with FC allocations and corresponding negative ledger entries', () => {
  const result = planSupplierPayment(base);
  assert.equal(result.amountFC, 280000);
  assert.equal(result.payment.type, 'payment');
  assert.equal(result.ledgerEntries[0].balanceDeltaFC, -200000);
  assert.equal(result.unallocatedCreditFC, 80000);
  assert.equal(result.ledgerEntries[1].balanceDeltaFC, -80000);
  assert.equal(result.ledgerEntries.reduce((sum, item) => sum + item.balanceDeltaFC, 0), -280000);
});

test('supports fully allocated FC payments', () => {
  const result = planSupplierPayment({
    ...base, amount: 250000, currency: 'FC',
    allocations: [{ purchaseOrderId: 'po-1', amount: 250000 }]
  });
  assert.equal(result.amountFC, 250000);
  assert.equal(result.unallocatedCreditFC, 0);
  assert.equal(result.ledgerEntries.length, 1);
});

test('rejects over-allocation, duplicate orders, and invalid payments', () => {
  assert.throws(() => planSupplierPayment({ ...base, allocations: [{ purchaseOrderId: 'po-1', amount: 300000 }] }), /dépasse le montant/);
  assert.throws(() => planSupplierPayment({ ...base, allocations: [{ purchaseOrderId: 'po-1', amount: 100000 }, { purchaseOrderId: 'po-1', amount: 100000 }] }), /une seule fois/);
  assert.throws(() => planSupplierPayment({ ...base, amount: 0 }), /strictement positif/);
  assert.throws(() => planSupplierPayment({ ...base, supplier: { ...supplier, active: false } }), /archivé/);
  assert.throws(() => planSupplierPayment({ ...base, allocations: [{ purchaseOrderId: 'unknown', amount: 100 }] }), /aucune dette/);
});
