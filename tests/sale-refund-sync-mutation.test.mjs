import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSaleRefundSyncMutation } from '../src/services/saleRefundSyncMutation.ts';

const sale = {
  id: 'VTE-2026-0042', syncId: 'sale-sync-42',
  date: '2026-12-09T10:00:00.000Z', cashierName: 'Caissier',
  customerId: 'customer-1', customerName: 'Client',
  items: [
    { productId: 'p1', productName: 'Produit 1', sku: 'P1', quantity: 2, purchasePrice: 2, unitPrice: 5, discountPercentage: 0, total: 10 },
    { productId: 'p1', productName: 'Produit 1', sku: 'P1', quantity: 1, purchasePrice: 2, unitPrice: 5, discountPercentage: 0, total: 5 },
    { productId: 'p2', productName: 'Produit 2', sku: 'P2', quantity: 1, purchasePrice: 3, unitPrice: 8, discountPercentage: 0, total: 8 }
  ],
  subtotal: 23, discountTotal: 0, taxTotal: 0, total: 23,
  paymentMethod: 'especes', paidInCurrency: 'FC', exchangeRateUsed: 2800,
  amountReceived: 23, changeGiven: 0, changeCurrency: 'FC', status: 'complete'
};
const customerBefore = {
  id: 'customer-1', name: 'Client', phone: '0990000000',
  totalSpent: 100, ordersCount: 4, loyaltyPoints: 30, debtBalance: 0,
  createdAt: '2026-12-01T10:00:00.000Z', revision: 2
};
const customerAfter = { ...customerBefore, totalSpent: 77, ordersCount: 3, loyaltyPoints: 26, revision: 3 };
const productsBefore = [
  { id: 'p1', name: 'Produit 1', stockQuantity: 5, revision: 0 },
  { id: 'p2', name: 'Produit 2', stockQuantity: 3, revision: 0 }
];
const productsAfter = (operationId = 'refund-42') => [
  { id: 'p1', name: 'Produit 1', stockQuantity: 8, revision: 1, lastStockOperationId: operationId },
  { id: 'p2', name: 'Produit 2', stockQuantity: 4, revision: 1, lastStockOperationId: operationId }
];

test('builds one immutable refund with aggregated positive stock movements and customer reversal', () => {
  const mutation = buildSaleRefundSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', refundId: 'refund-42',
    date: '2026-12-10T10:00:00.000Z',
    saleBefore: sale, saleAfter: { ...sale, status: 'refunded', refundOperationId: 'refund-42' },
    customerBefore, customerAfter, productsBefore, productsAfter: productsAfter()
  });
  assert.equal(mutation.entity, 'saleRefundOperations');
  assert.equal(mutation.payload.stockMovements.length, 2);
  assert.deepEqual(mutation.payload.stockMovements.map(m => m.quantityDelta), [3, 1]);
  assert.equal(mutation.payload.customerAfter.totalSpent, 77);
  assert.deepEqual(mutation.payload.stockDeltas, { p1: 3, p2: 1 });
});

test('rejects duplicate refund attempt after the sale is already refunded', () => {
  assert.throws(() => buildSaleRefundSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', refundId: 'refund-43',
    date: '2026-12-10T10:00:00.000Z',
    saleBefore: { ...sale, status: 'refunded' },
    saleAfter: { ...sale, status: 'refunded', refundOperationId: 'refund-43' }, customerBefore, customerAfter
  }), /ne peut pas être remboursée/);
});

test('rejects a credit refund when the sale has no customer snapshot', () => {
  const creditSale = { ...sale, paymentMethod: 'credit', amountReceived: 0 };
  assert.throws(() => buildSaleRefundSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', refundId: 'refund-credit-no-customer',
    date: '2026-12-10T10:00:00.000Z',
    saleBefore: creditSale, saleAfter: { ...creditSale, status: 'refunded', refundOperationId: 'refund-credit-no-customer' }
  }), /doit conserver sa fiche client/);
});

test('rejects credit refund when the debt was already settled', () => {
  const creditSale = { ...sale, paymentMethod: 'credit', amountReceived: 0 };
  assert.throws(() => buildSaleRefundSyncMutation({
    storeId: 'store-1', actorUid: 'uid-1', refundId: 'refund-credit',
    date: '2026-12-10T10:00:00.000Z',
    saleBefore: creditSale, saleAfter: { ...creditSale, status: 'refunded', refundOperationId: 'refund-credit' },
    customerBefore: { ...customerBefore, debtBalance: 10 },
    customerAfter: { ...customerBefore, debtBalance: 0, totalSpent: 77, ordersCount: 3, loyaltyPoints: 26, revision: 3 }
  }), /dette a déjà été/);
});
