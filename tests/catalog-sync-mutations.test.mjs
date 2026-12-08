import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalogCreateMutation } from '../src/services/catalogSyncMutations.ts';

const product = { id: 'prod-1', name: 'Riz', createdAt: '2026-12-08T08:00:00.000Z' };
const customer = { id: 'cust-1', name: 'Client', createdAt: '2026-12-08T08:01:00.000Z' };

test('builds a stable create intent for a product', () => {
  const mutation = buildCatalogCreateMutation('store-1', 'products', product);
  assert.equal(mutation.id, 'products-create:prod-1');
  assert.equal(mutation.operation, 'create');
  assert.equal(mutation.documentId, product.id);
  assert.deepEqual(mutation.payload, product);
});

test('builds a stable create intent for a customer', () => {
  const mutation = buildCatalogCreateMutation('store-1', 'customers', customer);
  assert.equal(mutation.id, 'customers-create:cust-1');
  assert.equal(mutation.entity, 'customers');
  assert.deepEqual(mutation.payload, customer);
});

test('rejects invalid tenant, document identity, and timestamp', () => {
  assert.throws(() => buildCatalogCreateMutation('../other', 'products', product));
  assert.throws(() => buildCatalogCreateMutation('store-1', 'products', { ...product, id: 'bad/id' }));
  assert.throws(() => buildCatalogCreateMutation('store-1', 'customers', { ...customer, createdAt: 'invalid' }));
});
