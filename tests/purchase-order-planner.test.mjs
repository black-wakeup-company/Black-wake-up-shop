import test from 'node:test';
import assert from 'node:assert/strict';
import { planPurchaseOrder } from '../src/services/purchaseOrderPlanner.ts';

const supplier = { id: 'sup-1', name: 'Fournisseur A', phone: '', active: true, createdAt: '2026-12-01T00:00:00.000Z' };
const products = [
  { id: 'p-1', name: 'Riz', sku: 'RIZ-1', unit: 'sac', stockQuantity: 0 },
  { id: 'p-2', name: 'Huile', sku: 'HUI-1', unit: 'bidon', stockQuantity: 2 }
];
const base = {
  supplier, products, lines: [{ productId: 'p-1', quantity: 3, unitCost: 12.5 }],
  orderId: 'po-1', currency: 'USD', exchangeRateUsed: 2800,
  orderDate: '2026-12-08', createdAt: '2026-12-08T10:00:00.000Z', createdBy: 'cashier-1'
};

test('creates an ordered purchase with product snapshots and calculated totals', () => {
  const order = planPurchaseOrder(base);
  assert.equal(order.status, 'ordered');
  assert.equal(order.supplierName, 'Fournisseur A');
  assert.equal(order.items[0].productName, 'Riz');
  assert.equal(order.items[0].receivedQuantity, 0);
  assert.equal(order.subtotal, 37.5);
  assert.equal(order.total, 37.5);
  assert.equal(order.exchangeRateUsed, 2800);
});

test('accepts zero-cost samples and trims optional notes', () => {
  const order = planPurchaseOrder({ ...base, lines: [{ productId: 'p-1', quantity: 1, unitCost: 0 }], notes: '  Échantillon  ' });
  assert.equal(order.total, 0);
  assert.equal(order.notes, 'Échantillon');
});

test('rejects archived suppliers, duplicate products, invalid quantities and costs', () => {
  assert.throws(() => planPurchaseOrder({ ...base, supplier: { ...supplier, active: false } }), /archivé/);
  assert.throws(() => planPurchaseOrder({ ...base, lines: [...base.lines, ...base.lines] }), /une seule fois/);
  assert.throws(() => planPurchaseOrder({ ...base, lines: [{ productId: 'p-1', quantity: 0, unitCost: 1 }] }), /quantité/);
  assert.throws(() => planPurchaseOrder({ ...base, lines: [{ productId: 'p-1', quantity: 1, unitCost: -1 }] }), /coût unitaire/);
});

test('rejects unknown products, empty lines and invalid exchange rates', () => {
  assert.throws(() => planPurchaseOrder({ ...base, lines: [{ productId: 'missing', quantity: 1, unitCost: 1 }] }), /introuvable/);
  assert.throws(() => planPurchaseOrder({ ...base, lines: [] }), /au moins un article/);
  assert.throws(() => planPurchaseOrder({ ...base, exchangeRateUsed: 0 }), /taux de change/);
});
