import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplierFinancialSyncMutation } from '../src/services/supplierFinancialSyncMutation.ts';

const payment = {
  id: 'SP-1', supplierId: 'supplier-1', date: '2026-12-09T10:00:00.000Z',
  type: 'payment', amount: 10, currency: 'USD', exchangeRateUsed: 2800,
  amountFC: 28000, paymentMethod: 'cash', allocations: [],
  createdBy: 'owner-1'
};
const ledger = [{
  id: 'SP-1-credit', supplierId: 'supplier-1', type: 'payment',
  sourceId: 'SP-1', date: payment.date, currency: 'USD', amount: 10,
  exchangeRateUsed: 2800, amountFC: 28000, balanceDeltaFC: -28000,
  description: 'Advance', createdBy: 'owner-1'
}];

test('builds one tenant-scoped immutable mutation for a supplier payment and its ledger', () => {
  const mutation = buildSupplierFinancialSyncMutation({
    storeId: 'store-1', actorUid: 'owner-1', operation: 'payment',
    transaction: payment, ledgerEntries: ledger
  });
  assert.equal(mutation.entity, 'supplierFinancialOperations');
  assert.equal(mutation.operation, 'create');
  assert.equal(mutation.documentId, payment.id);
  assert.equal(mutation.payload.id, payment.id);
  assert.equal(mutation.payload.supplierId, payment.supplierId);
  assert.deepEqual(mutation.payload.ledgerEntries, ledger);
});

test('builds a refund mutation only when the authenticated actor received it', () => {
  const refund = {
    id: 'SR-1', supplierId: 'supplier-1', date: payment.date,
    amount: 10, currency: 'USD', exchangeRateUsed: 2800, amountFC: 28000,
    paymentMethod: 'cash', allocations: [{ purchaseOrderId: 'PO-1', amount: 28000 }],
    receivedBy: 'manager-1'
  };
  const refundLedger = [{
    ...ledger[0], id: 'SR-1-1', type: 'supplier_refund',
    sourceId: 'SR-1', createdBy: 'manager-1'
  }];
  const mutation = buildSupplierFinancialSyncMutation({
    storeId: 'store-1', actorUid: 'manager-1', operation: 'refund',
    transaction: refund, ledgerEntries: refundLedger
  });
  assert.equal(mutation.payload.operation, 'refund');
  assert.equal(mutation.payload.id, 'SR-1');
});

test('rejects cross-tenant, mismatched, or unauthored financial records', () => {
  assert.throws(() => buildSupplierFinancialSyncMutation({
    storeId: 'store/foreign', actorUid: 'owner-1', operation: 'payment',
    transaction: payment, ledgerEntries: ledger
  }), /boutique/i);
  assert.throws(() => buildSupplierFinancialSyncMutation({
    storeId: 'store-1', actorUid: 'attacker', operation: 'payment',
    transaction: payment, ledgerEntries: ledger
  }), /auteur/i);
  assert.throws(() => buildSupplierFinancialSyncMutation({
    storeId: 'store-1', actorUid: 'owner-1', operation: 'payment',
    transaction: payment, ledgerEntries: [{ ...ledger[0], sourceId: 'OTHER' }]
  }), /correspond pas/i);
  assert.throws(() => buildSupplierFinancialSyncMutation({
    storeId: 'store-1', actorUid: 'owner-1', operation: 'payment',
    transaction: payment, ledgerEntries: [{ ...ledger[0], type: 'supplier_refund' }]
  }), /incompatible/i);
});
