import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resetTenantLocalData } from '../src/services/resetTenantLocalData.ts';

const createStorage = (initial = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    key(index) { return [...values.keys()][index] ?? null; },
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(String(key), String(value)); },
    removeItem(key) { values.delete(key); },
    has(key) { return values.has(key); }
  };
};

test('local reset removes only the exact target boutique namespace', async () => {
  const original = globalThis.localStorage;
  globalThis.localStorage = createStorage({
    'boutiquepro:store:owner-alpha:products:v1': 'alpha-products',
    'boutiquepro:store:owner-alpha:settings:v1': 'alpha-settings',
    'boutiquepro:store:owner-alpha-2:products:v1': 'other-tenant',
    'boutiquepro_products_v2': 'legacy-data'
  });

  try {
    const result = await resetTenantLocalData('owner-alpha');
    assert.equal(result.localStorageKeysRemoved, 2);
    assert.equal(result.pendingSyncItemsRemoved, 0);
    assert.equal(globalThis.localStorage.getItem('boutiquepro:store:owner-alpha:products:v1'), null);
    assert.equal(globalThis.localStorage.getItem('boutiquepro:store:owner-alpha:settings:v1'), null);
    assert.equal(globalThis.localStorage.getItem('boutiquepro:store:owner-alpha-2:products:v1'), 'other-tenant');
    assert.equal(globalThis.localStorage.getItem('boutiquepro_products_v2'), 'legacy-data');
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
});

test('local reset rejects malformed tenant identifiers before deleting data', async () => {
  const original = globalThis.localStorage;
  globalThis.localStorage = createStorage({ 'boutiquepro:store:owner-alpha:products:v1': 'keep' });

  try {
    await assert.rejects(resetTenantLocalData('owner-alpha/../owner-beta'), /invalide/);
    assert.equal(globalThis.localStorage.getItem('boutiquepro:store:owner-alpha:products:v1'), 'keep');
  } finally {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  }
});
