import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSaleOperations } from '../src/services/saleOperationHydration.ts';

const sale = () => ({
  id: 'VTE-1', syncId: 'sale-1', date: '2026-12-09T10:00:00.000Z',
  cashierName: 'Caisse', customerId: 'c-1', customerName: 'Client',
  items: [{ productId: 'p-1', productName: 'Produit', sku: 'P1', quantity: 1, purchasePrice: 2, unitPrice: 10, discountPercentage: 0, total: 10 }],
  subtotal: 10, discountTotal: 0, taxTotal: 0, total: 10,
  paymentMethod: 'credit', paidInCurrency: 'FC', exchangeRateUsed: 2800,
  amountReceived: 0, changeGiven: 0, changeCurrency: 'FC', status: 'complete'
});
const before = () => ({
  id: 'c-1', name: 'Client', phone: '000', totalSpent: 0, ordersCount: 0,
  loyaltyPoints: 0, debtBalance: 0, createdAt: '2026-01-01T00:00:00.000Z', revision: 0
});
const after = () => ({ ...before(), totalSpent: 10, ordersCount: 1, loyaltyPoints: 2, debtBalance: 10, revision: 1 });
const operation = () => ({
  id: 'sale-1', createdBy: 'cashier', sale: sale(), customerBefore: before(), customerAfter: after(),
  stockMovements: [{ id: 'm-1', productId: 'p-1', quantityDelta: -1 }]
});

test('hydrates a sale and customer debt once, even when the same event is replayed', () => {
  const first = mergeSaleOperations({ sales: [], customers: [before()] }, [operation()]);
  const second = mergeSaleOperations(first, [operation()]);
  assert.equal(second.sales.length, 1);
  assert.equal(second.customers.length, 1);
  assert.equal(second.customers[0].debtBalance, 10);
  assert.equal(second.customers[0].revision, 1);
});

test('rejects a conflicting sale or same-revision customer state', () => {
  assert.throws(() => mergeSaleOperations({
    sales: [{ ...sale(), total: 11 }], customers: [before()]
  }, [operation()]), /vente existe déjà/);
  assert.throws(() => mergeSaleOperations({
    sales: [], customers: [{ ...after(), debtBalance: 99 }]
  }, [operation()]), /Conflit de révision/);
});
