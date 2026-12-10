import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSaleRefundOperations } from '../src/services/saleRefundHydration.ts';

const before = {
  id: 'VTE-2026-0042', syncId: 'sale-sync-42', date: '2026-12-09T10:00:00.000Z',
  cashierName: 'Caissier', customerId: 'customer-1', customerName: 'Client',
  items: [{ productId: 'p1', productName: 'Produit', sku: 'P1', quantity: 1, purchasePrice: 2, unitPrice: 5, discountPercentage: 0, total: 5 }],
  subtotal: 5, discountTotal: 0, taxTotal: 0, total: 5, paymentMethod: 'especes',
  paidInCurrency: 'FC', exchangeRateUsed: 2800, amountReceived: 5, changeGiven: 0,
  changeCurrency: 'FC', status: 'complete'
};
const after = { ...before, status: 'refunded', refundOperationId: 'refund-1' };
const customerBefore = { id: 'customer-1', name: 'Client', phone: '0990000000', totalSpent: 5, ordersCount: 1, loyaltyPoints: 1, debtBalance: 0, createdAt: '2026-12-01T00:00:00.000Z', revision: 0 };
const customerAfter = { ...customerBefore, totalSpent: 0, ordersCount: 0, loyaltyPoints: 0, revision: 1 };
const event = {
  id: 'refund-1', saleId: 'sale-sync-42', saleBefore: before, saleAfter: after,
  customerBefore, customerAfter,
  stockMovements: [{ id: 'refund-1-p1', productId: 'p1', quantityDelta: 1, reason: 'refund', referenceId: 'sale-sync-42', createdAt: '2026-12-10T00:00:00.000Z', createdBy: 'uid-1' }],
  createdAt: '2026-12-10T00:00:00.000Z', createdBy: 'uid-1'
};

test('hydrates refunded sale and customer snapshot idempotently', () => {
  const merged = mergeSaleRefundOperations({ sales: [before], customers: [customerBefore] }, [event, event]);
  assert.equal(merged.sales.length, 1);
  assert.equal(merged.sales[0].status, 'refunded');
  assert.equal(merged.customers[0].totalSpent, 0);
  assert.equal(merged.customers[0].revision, 1);
});
