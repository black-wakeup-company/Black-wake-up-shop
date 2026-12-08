import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { enqueueCompletedSale } from '../src/services/enqueueCompletedSale.ts';
import { syncOutbox } from '../src/services/syncOutbox.ts';

test('enqueueCompletedSale durably records the sale and its stock event as one batch', async () => {
  const storeId = `store-sale-${Math.random().toString(36).slice(2)}`;
  const sale = {
    id: 'VTE-2026-0101',
    syncId: `sync-sale-${Math.random().toString(36).slice(2)}`,
    date: '2026-12-08T12:00:00.000Z',
    cashierName: 'Caisse 1',
    customerName: 'Client comptoir',
    items: [{ productId: 'product-1', productName: 'Produit', sku: 'P1', quantity: 2, purchasePrice: 5, unitPrice: 8, discountPercentage: 0, total: 16 }],
    subtotal: 16,
    discountTotal: 0,
    taxTotal: 0,
    total: 16,
    paymentMethod: 'especes' as const,
    paidInCurrency: 'FC' as const,
    exchangeRateUsed: 2850,
    amountReceived: 20,
    changeGiven: 4,
    changeCurrency: 'FC' as const,
    status: 'complete' as const
  };

  const count = await enqueueCompletedSale(sale, { storeId, actorUid: 'cashier-1' });
  assert.equal(count, 2);
  const pending = await syncOutbox.listPending(storeId);
  assert.equal(pending.length, 2);
  assert.ok(pending.some(item => item.entity === 'sales' && item.documentId === sale.syncId));
  assert.ok(pending.some(item => item.entity === 'stockMovements'
    && item.payload?.quantityDelta === -2
    && item.payload?.createdBy === 'cashier-1'));
});
