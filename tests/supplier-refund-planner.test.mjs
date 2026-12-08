import test from 'node:test';
import assert from 'node:assert/strict';
import { planSupplierRefund } from '../src/services/supplierRefundPlanner.ts';

const supplier = { id: 'sup-1', name: 'Fournisseur A', phone: '', active: true, createdAt: '2026-01-01' };
const base = {
  supplier, amount: 10, currency: 'USD' as const, exchangeRateUsed: 2800,
  paymentMethod: 'mobile_money' as const,
  allocations: [{ purchaseOrderId: 'PO-1', amount: 28000 }],
  outstandingByOrder: { 'PO-1': 50000 },
  refundId: 'RF-1', date: '2026-12-08T10:00:00.000Z', receivedBy: 'cashier-1'
};

test('creates an FC-valued refund and reduces the order payable balance', () => {
  const plan = planSupplierRefund(base);
  assert.equal(plan.amountFC, 28000);
  assert.equal(plan.refund.amountFC, 28000);
  assert.equal(plan.ledgerEntries.length, 1);
  assert.equal(plan.ledgerEntries[0].type, 'supplier_refund');
  assert.equal(plan.ledgerEntries[0].balanceDeltaFC, -28000);
  assert.equal(plan.ledgerEntries[0].purchaseOrderId, 'PO-1');
});

test('accepts a fully allocated FC refund and trims optional text', () => {
  const plan = planSupplierRefund({
    ...base, amount: 1200, currency: 'FC', allocations: [{ purchaseOrderId: 'PO-1', amount: 1200 }],
    reference: '  REF-9 ', reason: '  Retour marchandise '
  });
  assert.equal(plan.refund.amountFC, 1200);
  assert.equal(plan.refund.reference, 'REF-9');
  assert.equal(plan.refund.reason, 'Retour marchandise');
});

test('rejects inactive supplier, invalid amount and invalid rate', () => {
  assert.throws(() => planSupplierRefund({ ...base, supplier: { ...supplier, active: false } }), /archivé/);
  assert.throws(() => planSupplierRefund({ ...base, amount: 0 }), /strictement positif/);
  assert.throws(() => planSupplierRefund({ ...base, exchangeRateUsed: 0 }), /taux de change/);
});

test('rejects missing, duplicate and overdrawn order allocations', () => {
  assert.throws(() => planSupplierRefund({ ...base, allocations: [] }), /au moins une commande/);
  assert.throws(() => planSupplierRefund({ ...base, allocations: [
    { purchaseOrderId: 'PO-1', amount: 14000 }, { purchaseOrderId: 'PO-1', amount: 14000 }
  ] }), /une seule fois/);
  assert.throws(() => planSupplierRefund({ ...base, allocations: [{ purchaseOrderId: 'PO-1', amount: 60000 }] }), /dépasse/);
});

test('requires the complete refund amount to be allocated', () => {
  assert.throws(() => planSupplierRefund({
    ...base, allocations: [{ purchaseOrderId: 'PO-1', amount: 27000 }]
  }), /entièrement affecté/);
});

test('rejects invalid IDs and dates', () => {
  assert.throws(() => planSupplierRefund({ ...base, refundId: 'bad/id' }), /Identifiant/);
  assert.throws(() => planSupplierRefund({ ...base, date: 'not-a-date' }), /date/);
});
