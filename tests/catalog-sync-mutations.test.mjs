import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalogCreateMutation, buildCatalogUpdateMutation } from '../src/services/catalogSyncMutations.ts';

const product = { id: 'prod-1', name: 'Riz', createdAt: '2026-12-08T08:00:00.000Z' };
const customer = { id: 'cust-1', name: 'Client', createdAt: '2026-12-08T08:01:00.000Z' };
const supplier = { id: 'supplier-1', name: 'Grossiste', active: true, createdAt: '2026-12-08T08:02:00.000Z' };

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

test('builds ordered revision-aware update intents for products and customers', () => {
  const productUpdate = buildCatalogUpdateMutation('store-1', 'products', {
    ...product, name: 'Riz modifié', revision: 1
  }, 0, product);
  const nextProductUpdate = buildCatalogUpdateMutation('store-1', 'products', {
    ...product, name: 'Riz final', revision: 2
  }, 1, { ...product, name: 'Riz modifié', revision: 1 });
  const customerUpdate = buildCatalogUpdateMutation('store-1', 'customers', {
    ...customer, name: 'Client modifié', revision: 0
  }, 0, customer);

  assert.equal(productUpdate.operation, 'update');
  assert.equal(productUpdate.expectedRevision, 0);
  assert.deepEqual(productUpdate.basePayload, product);
  assert.equal(productUpdate.id, 'products-update:prod-1:0000000001');
  assert.equal(nextProductUpdate.id, 'products-update:prod-1:0000000002');
  assert.equal(customerUpdate.expectedRevision, 0);
  assert.equal(customerUpdate.entity, 'customers');
});

test('rejects invalid expected revision for catalog updates', () => {
  assert.throws(() => buildCatalogUpdateMutation('store-1', 'products', product, -1, product));
  assert.throws(() => buildCatalogUpdateMutation('store-1', 'customers', customer, 1.5, customer));
  assert.throws(() => buildCatalogUpdateMutation('store-1', 'customers', customer, 0, { ...customer, revision: 2 }), /état de référence/);
});

test('builds create and revision-aware update intents for suppliers', () => {
  const created = buildCatalogCreateMutation('store-1', 'suppliers', supplier);
  assert.equal(created.entity, 'suppliers');
  assert.equal(created.documentId, supplier.id);
  assert.deepEqual(created.payload, supplier);

  const updatedRecord = { ...supplier, name: 'Grossiste modifié', revision: 1 };
  const updated = buildCatalogUpdateMutation('store-1', 'suppliers', updatedRecord, 0, supplier);
  assert.equal(updated.entity, 'suppliers');
  assert.equal(updated.expectedRevision, 0);
  assert.deepEqual(updated.basePayload, supplier);
  assert.deepEqual(updated.payload, updatedRecord);
});
