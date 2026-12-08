import test from 'node:test';
import assert from 'node:assert/strict';
import { planPurchaseReceipt } from '../src/services/purchaseReceiptPlanner.ts';

const order = (overrides = {}) => ({
  id: 'po-1',
  supplierId: 'supplier-1',
  supplierName: 'Grossiste',
  orderDate: '2026-12-01T08:00:00.000Z',
  status: 'ordered',
  currency: 'USD',
  exchangeRateUsed: 2800,
  items: [{
    productId: 'product-1', productName: 'Riz', sku: 'RIZ-01', unit: 'sac',
    orderedQuantity: 10, receivedQuantity: 0, unitCost: 2, lineTotal: 20
  }],
  subtotal: 20,
  total: 20,
  createdAt: '2026-12-01T08:00:00.000Z',
  createdBy: 'owner-1',
  ...overrides
});

const product = (overrides = {}) => ({
  id: 'product-1', revision: 2, name: 'Riz', sku: 'RIZ-01', barcode: '',
  category: 'Alimentation', purchasePrice: 100, salePrice: 150,
  stockQuantity: 5, minStockThreshold: 2, unit: 'sac',
  createdAt: '2026-11-01T08:00:00.000Z',
  ...overrides
});

const input = (overrides = {}) => ({
  order: order(),
  products: [product()],
  quantities: { 'product-1': 3 },
  receiptId: 'receipt-1',
  idempotencyKey: 'purchase-receipt:po-1:receipt-1',
  receivedAt: '2026-12-08T09:00:00.000Z',
  receivedBy: 'owner-1',
  ...overrides
});

test('plans a partial USD receipt, weighted stock cost and supplier debt consistently', () => {
  const source = input();
  const plan = planPurchaseReceipt(source);

  assert.equal(plan.order.status, 'partially_received');
  assert.equal(plan.order.items[0].receivedQuantity, 3);
  assert.equal(plan.products[0].stockQuantity, 8);
  assert.equal(plan.products[0].purchasePrice, 2162.5);
  assert.equal(plan.products[0].revision, 3);
  assert.equal(plan.receipt.items[0].unitCostFC, 5600);
  assert.equal(plan.receipt.items[0].lineTotalFC, 16800);
  assert.equal(plan.totalFC, 16800);
  assert.equal(plan.ledgerEntry.balanceDeltaFC, 16800);
  assert.equal(plan.ledgerEntry.amount, 6);
  assert.equal(plan.ledgerEntry.sourceId, plan.receipt.id);

  // The planner is pure: it never mutates the input snapshots.
  assert.equal(source.order.items[0].receivedQuantity, 0);
  assert.equal(source.products[0].stockQuantity, 5);
  assert.equal(source.products[0].purchasePrice, 100);
});

test('marks an order received only when every ordered unit has arrived', () => {
  const plan = planPurchaseReceipt(input({
    order: order({
      items: [{ ...order().items[0], receivedQuantity: 8 }]
    }),
    quantities: { 'product-1': 2 }
  }));
  assert.equal(plan.order.status, 'received');
  assert.equal(plan.order.items[0].receivedQuantity, 10);
});

test('uses the saved order exchange rate and does not revalue FC purchases', () => {
  const fcOrder = order({
    currency: 'FC',
    exchangeRateUsed: 3000,
    items: [{ ...order().items[0], unitCost: 1500, lineTotal: 15000 }]
  });
  const plan = planPurchaseReceipt(input({ order: fcOrder, quantities: { 'product-1': 2 } }));
  assert.equal(plan.receipt.items[0].unitCostFC, 1500);
  assert.equal(plan.totalFC, 3000);
  assert.equal(plan.ledgerEntry.amount, 3000);
});

test('rejects over-receipt, unknown products and duplicate receipt quantities', () => {
  assert.throws(
    () => planPurchaseReceipt(input({ quantities: { 'product-1': 11 } })),
    /dépasse le reliquat/
  );
  assert.throws(
    () => planPurchaseReceipt(input({ quantities: { 'other-product': 1 } })),
    /ne figure pas dans la commande/
  );
  assert.throws(
    () => planPurchaseReceipt(input({ products: [] })),
    /Produit introuvable/
  );
});

test('refuses draft, cancelled and already received purchase orders', () => {
  for (const status of ['draft', 'cancelled', 'received']) {
    assert.throws(
      () => planPurchaseReceipt(input({ order: order({ status }) })),
      /ne peut plus recevoir/
    );
  }
});

test('rejects invalid quantities, rates, dates and idempotency identifiers', () => {
  assert.throws(() => planPurchaseReceipt(input({ quantities: { 'product-1': -1 } })), /Quantité reçue invalide/);
  assert.throws(() => planPurchaseReceipt(input({ order: order({ exchangeRateUsed: 0 }) })), /taux de change/);
  assert.throws(() => planPurchaseReceipt(input({ receivedAt: 'invalid' })), /Date de réception/);
  assert.throws(() => planPurchaseReceipt(input({ idempotencyKey: 'bad/key' })), /clé d’idempotence/);
});

test('accepts a legitimate zero-cost receipt without creating supplier debt', () => {
  const freeOrder = order({
    currency: 'FC',
    items: [{ ...order().items[0], unitCost: 0, lineTotal: 0 }]
  });
  const freeProduct = product({ stockQuantity: 0, purchasePrice: 0 });
  const plan = planPurchaseReceipt(input({
    order: freeOrder,
    products: [freeProduct],
    quantities: { 'product-1': 2 }
  }));
  assert.equal(plan.products[0].stockQuantity, 2);
  assert.equal(plan.products[0].purchasePrice, 0);
  assert.equal(plan.totalFC, 0);
  assert.equal(plan.ledgerEntry.balanceDeltaFC, 0);
  assert.equal(plan.receipt.items[0].quantityReceived, 2);
});
