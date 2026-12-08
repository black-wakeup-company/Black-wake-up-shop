import test from 'node:test';
import assert from 'node:assert/strict';
import { previewCatalogThreeWayMerge } from '../src/utils/catalogConflictMerge.ts';

test('merges independent local and remote field changes', () => {
  const preview = previewCatalogThreeWayMerge(
    { id: 'p-1', name: 'Riz', price: 100, stockQuantity: 10, revision: 1 },
    { id: 'p-1', name: 'Riz premium', price: 100, stockQuantity: 10, revision: 2 },
    { id: 'p-1', name: 'Riz', price: 120, stockQuantity: 8, revision: 2 }
  );
  assert.equal(preview.canMergeAutomatically, true);
  assert.deepEqual(preview.conflictingFields, []);
  assert.deepEqual(preview.merged, {
    id: 'p-1', name: 'Riz premium', price: 120, stockQuantity: 8, revision: 2
  });
  assert.deepEqual(preview.localChanges, ['name']);
  assert.deepEqual(preview.remoteChanges, ['price', 'stockQuantity']);
});

test('reports overlapping changes to the same field instead of guessing', () => {
  const preview = previewCatalogThreeWayMerge(
    { id: 'p-1', name: 'Riz', price: 100, revision: 1 },
    { id: 'p-1', name: 'Riz premium', price: 100, revision: 2 },
    { id: 'p-1', name: 'Riz local', price: 110, revision: 2 }
  );
  assert.equal(preview.canMergeAutomatically, false);
  assert.equal(preview.merged, null);
  assert.deepEqual(preview.conflictingFields, ['name']);
});

test('accepts identical concurrent values and retains remote revision', () => {
  const preview = previewCatalogThreeWayMerge(
    { id: 'c-1', name: 'Client', revision: 3 },
    { id: 'c-1', name: 'Client fidèle', revision: 4 },
    { id: 'c-1', name: 'Client fidèle', revision: 4 }
  );
  assert.equal(preview.canMergeAutomatically, true);
  assert.equal(preview.merged.name, 'Client fidèle');
  assert.equal(preview.merged.revision, 4);
});

test('compares nested values independent of object key order', () => {
  const preview = previewCatalogThreeWayMerge(
    { id: 'p-1', metadata: { a: 1, b: 2 } },
    { id: 'p-1', metadata: { b: 2, a: 1 } },
    { id: 'p-1', metadata: { a: 1, b: 2 } }
  );
  assert.equal(preview.canMergeAutomatically, true);
  assert.deepEqual(preview.localChanges, []);
});

test('rejects snapshots belonging to different documents', () => {
  assert.throws(() => previewCatalogThreeWayMerge(
    { id: 'p-1' }, { id: 'p-1' }, { id: 'p-2' }
  ), /même document/);
});
