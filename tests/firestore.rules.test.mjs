import { readFile } from 'node:fs/promises';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import { createFirebaseSyncAdapter } from '../src/services/firebaseSyncAdapter.ts';
import { buildPurchaseReceiptSyncMutation } from '../src/services/purchaseReceiptSyncMutation.ts';
import { buildStockAdjustmentMutation } from '../src/services/stockAdjustmentSyncMutation.ts';
import { buildStocktakeMutation } from '../src/services/stocktakeSyncMutation.ts';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
  runTransaction
} from 'firebase/firestore';

const projectId = 'demo-boutiquepro';
let env;
const ownerUid = 'owner-1';
const managerUid = 'manager-1';
const cashierUid = 'cashier-1';
const otherOwnerUid = 'owner-2';
const storeId = ownerUid;

const member = (uid, role, active = true) => ({
  uid, role, active,
  displayName: role === 'owner' ? 'Owner' : role,
  email: `${uid}@example.test`,
  createdAt: new Date()
});

before(async () => {
  const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
  env = await initializeTestEnvironment({ projectId, firestore: { rules } });
});

after(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'stores', storeId), {
      ownerUid, name: 'Boutique test', ownerEmail: 'owner@example.test',
      createdAt: new Date(), schemaVersion: 1
    });
    await setDoc(doc(db, 'stores', storeId, 'members', ownerUid), member(ownerUid, 'owner'));
    await setDoc(doc(db, 'stores', storeId, 'members', managerUid), member(managerUid, 'manager'));
    await setDoc(doc(db, 'stores', storeId, 'members', cashierUid), member(cashierUid, 'cashier'));
    await setDoc(doc(db, 'stores', storeId, 'members', 'inactive-1'), member('inactive-1', 'cashier', false));
    await setDoc(doc(db, 'stores', otherOwnerUid), {
      ownerUid: otherOwnerUid, name: 'Other store', createdAt: new Date(), schemaVersion: 1
    });
    await setDoc(doc(db, 'stores', otherOwnerUid, 'members', otherOwnerUid), member(otherOwnerUid, 'owner'));
  });
});

const dbFor = (uid, email_verified = true) =>
  env.authenticatedContext(uid, { email_verified, email: `${uid}@example.test` }).firestore();

const validCustomer = (id, overrides = {}) => ({
  id, name: 'Client test', phone: '+243000000000',
  totalSpent: 0, ordersCount: 0, loyaltyPoints: 0, debtBalance: 0,
  createdAt: new Date().toISOString(), ...overrides
});

const validSale = (id, overrides = {}) => ({
  id, syncId: id, date: new Date().toISOString(),
  cashierName: 'Caissier test', customerName: 'Client Comptoir',
  items: [{ productId: 'p1', productName: 'Produit', sku: 'P1', quantity: 1,
    purchasePrice: 5, unitPrice: 10, discountPercentage: 0, total: 10 }],
  subtotal: 10, discountTotal: 0, taxTotal: 0, total: 10,
  paymentMethod: 'especes', paidInCurrency: 'FC', exchangeRateUsed: 2800,
  amountReceived: 10, changeGiven: 0, changeCurrency: 'FC', status: 'complete',
  ...overrides
});

test('owner can provision a store and owner membership atomically on first login', async () => {
  const newOwnerUid = 'new-owner-1';
  const db = dbFor(newOwnerUid);
  const storeRef = doc(db, 'stores', newOwnerUid);
  const memberRef = doc(db, 'stores', newOwnerUid, 'members', newOwnerUid);

  await assertSucceeds(runTransaction(db, async (transaction) => {
    const [storeSnapshot, memberSnapshot] = await Promise.all([
      transaction.get(storeRef),
      transaction.get(memberRef)
    ]);
    assert.equal(storeSnapshot.exists(), false);
    assert.equal(memberSnapshot.exists(), false);
    transaction.set(storeRef, {
      ownerUid: newOwnerUid,
      name: 'Ma boutique',
      primaryCurrency: 'CDF',
      ownerEmail: 'new-owner@example.test',
      createdAt: serverTimestamp(),
      schemaVersion: 1
    });
    transaction.set(memberRef, {
      uid: newOwnerUid,
      role: 'owner',
      displayName: 'Propriétaire',
      email: 'new-owner@example.test',
      active: true,
      createdAt: serverTimestamp()
    });
  }));

  await assertSucceeds(getDoc(storeRef));
  await assertSucceeds(getDoc(memberRef));
});


test('owner cannot change the primary currency to an unsupported value', async () => {
  const db = dbFor(ownerUid);
  await assertFails(updateDoc(doc(db, 'stores', storeId), {
    primaryCurrency: 'USD'
  }));
  await assertSucceeds(updateDoc(doc(db, 'stores', storeId), {
    primaryCurrency: 'CDF'
  }));
});

test('owner provisioning rejects an unsupported primary currency', async () => {
  const unsupportedOwnerUid = 'unsupported-currency-owner';
  const db = dbFor(unsupportedOwnerUid);
  await assertFails(setDoc(doc(db, 'stores', unsupportedOwnerUid), {
    ownerUid: unsupportedOwnerUid,
    name: 'Boutique devise non prise en charge',
    primaryCurrency: 'USD',
    ownerEmail: 'unsupported@example.test',
    createdAt: serverTimestamp(),
    schemaVersion: 1
  }));
});

test('owner provisioning rejects an unverified account', async () => {
  const unverifiedDb = dbFor('unverified-owner', false);
  await assertFails(setDoc(doc(unverifiedDb, 'stores', 'unverified-owner'), {
    ownerUid: 'unverified-owner', name: 'Nope', ownerEmail: 'unverified@example.test',
    createdAt: serverTimestamp(), schemaVersion: 1
  }));
});

test('owner provisioning refuses either incomplete pre-existing state', async () => {
  const partialStoreUid = 'partial-store-owner';
  const partialMemberUid = 'partial-member-owner';

  await env.withSecurityRulesDisabled(async (context) => {
    const adminDb = context.firestore();
    await setDoc(doc(adminDb, 'stores', partialStoreUid), {
      ownerUid: partialStoreUid, name: 'Partial store',
      ownerEmail: 'partial@example.test', createdAt: new Date(), schemaVersion: 1
    });
    await setDoc(doc(adminDb, 'stores', partialMemberUid, 'members', partialMemberUid), {
      ...member(partialMemberUid, 'owner')
    });
  });

  const storeOnlyDb = dbFor(partialStoreUid);
  await assertFails(setDoc(doc(storeOnlyDb, 'stores', partialStoreUid, 'members', partialStoreUid), {
    uid: partialStoreUid, role: 'owner', displayName: 'Owner',
    email: 'partial@example.test', active: true, createdAt: serverTimestamp()
  }));

  const memberOnlyDb = dbFor(partialMemberUid);
  await assertFails(setDoc(doc(memberOnlyDb, 'stores', partialMemberUid), {
    ownerUid: partialMemberUid, name: 'Must not be created',
    ownerEmail: 'partial@example.test', createdAt: serverTimestamp(), schemaVersion: 1
  }));
});

test('admin PIN verifier is private to the boutique owner', async () => {
  const ownerDb = dbFor(ownerUid);
  const verifierRef = doc(ownerDb, 'stores', storeId, 'adminSecurity', 'pin');
  const verifier = {
    algorithm: 'PBKDF2-SHA-256',
    iterations: 310000,
    salt: 'a'.repeat(32),
    hash: 'b'.repeat(64),
    updatedAt: serverTimestamp(),
    updatedBy: ownerUid
  };

  await assertSucceeds(setDoc(verifierRef, verifier));
  await assertSucceeds(getDoc(verifierRef));

  const managerDb = dbFor(managerUid);
  const cashierDb = dbFor(cashierUid);
  await assertFails(getDoc(doc(managerDb, 'stores', storeId, 'adminSecurity', 'pin')));
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'adminSecurity', 'pin')));
  await assertFails(setDoc(doc(managerDb, 'stores', storeId, 'adminSecurity', 'pin'), verifier));
  await assertFails(getDoc(doc(ownerDb, 'stores', otherOwnerUid, 'adminSecurity', 'pin')));
});

test('settings documents are restricted to the main document', async () => {
  const ownerDb = dbFor(ownerUid);
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'settings', 'extra'), {
    boutiqueName: 'Unexpected settings'
  }));
  await assertFails(getDoc(doc(ownerDb, 'stores', storeId, 'settings', 'extra')));
});

test('owner can read own store and create products', async () => {
  const db = dbFor(ownerUid);
  await assertSucceeds(getDoc(doc(db, 'stores', storeId)));
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'products', 'p1'), { id: 'p1', name: 'Test' }));
});

test('manager can manage products and expenses, but not members or settings', async () => {
  const db = dbFor(managerUid);
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'products', 'p1'), { id: 'p1' }));
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'expenses', 'e1'), { id: 'e1' }));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'settings', 'main'), { boutiqueName: 'Nope' }));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'members', 'new-member'), member('new-member', 'cashier')));
});

test('cashier can create sales and read products but cannot alter stock or expenses', async () => {
  const db = dbFor(cashierUid);
  await assertSucceeds(getDoc(doc(db, 'stores', storeId, 'products', 'p1')));
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'sales', 's1'), validSale('s1')));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'products', 'p2'), { id: 'p2' }));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'expenses', 'e1'), { id: 'e1' }));
});

test('credit sales require an existing customer and valid sale totals', async () => {
  const db = dbFor(cashierUid);
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'customers', 'credit-customer'),
    validCustomer('credit-customer')));
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'sales', 'credit-sale-valid'),
    validSale('credit-sale-valid', { paymentMethod: 'credit', amountReceived: 0,
      customerId: 'credit-customer', customerName: 'Client test' })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'sales', 'credit-sale-no-customer'),
    validSale('credit-sale-no-customer', { paymentMethod: 'credit', amountReceived: 0 })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'sales', 'credit-sale-unknown-customer'),
    validSale('credit-sale-unknown-customer', { paymentMethod: 'credit', amountReceived: 0,
      customerId: 'missing-customer' })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'sales', 'sale-negative-total'),
    validSale('sale-negative-total', { total: -1 })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'sales', 'sale-extra-field'),
    validSale('sale-extra-field', { privileged: true })));
});

test('customer documents require bounded and non-negative business fields', async () => {
  const db = dbFor(ownerUid);
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'customers', 'valid-customer'),
    validCustomer('valid-customer')));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'customers', 'negative-debt'),
    validCustomer('negative-debt', { debtBalance: -100 })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'customers', 'unexpected-field'),
    validCustomer('unexpected-field', { isAdmin: true })));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'customers', 'wrong-id'),
    validCustomer('different-id')));
});

test('unverified and inactive accounts cannot access store data', async () => {
  const unverified = dbFor(cashierUid, false);
  await assertFails(getDoc(doc(unverified, 'stores', storeId, 'products', 'p1')));
  const inactive = dbFor('inactive-1');
  await assertFails(getDoc(doc(inactive, 'stores', storeId, 'products', 'p1')));
});

test('a member cannot read or write another boutique', async () => {
  const db = dbFor(ownerUid);
  await assertFails(getDoc(doc(db, 'stores', otherOwnerUid)));
  await assertFails(setDoc(doc(db, 'stores', otherOwnerUid, 'products', 'intrusion'), { id: 'intrusion' }));
});

test('owner alone can suspend an employee; employee cannot change own role', async () => {
  const ownerDb = dbFor(ownerUid);
  await assertSucceeds(updateDoc(doc(ownerDb, 'stores', storeId, 'members', cashierUid), {
    uid: cashierUid, role: 'cashier', displayName: 'cashier',
    email: 'cashier-1@example.test', active: false,
    createdAt: (await getDoc(doc(ownerDb, 'stores', storeId, 'members', cashierUid))).data().createdAt
  }));
  const cashierDb = dbFor(cashierUid);
  await assertFails(updateDoc(doc(cashierDb, 'stores', storeId, 'members', cashierUid), { role: 'manager' }));
});

test('owner can change employee role and suspension cannot be self-reversed', async () => {
  const ownerDb = dbFor(ownerUid);
  const employeeUid = 'role-change-employee';
  const memberRef = doc(ownerDb, 'stores', storeId, 'members', employeeUid);
  await assertSucceeds(setDoc(memberRef, {
    uid: employeeUid, role: 'cashier', displayName: 'Employee',
    email: 'role-change@example.test', active: false, status: 'pending',
    createdAt: serverTimestamp()
  }));

  const employeeDb = env.authenticatedContext(employeeUid, {
    email_verified: true, email: 'role-change@example.test'
  }).firestore();
  await assertSucceeds(updateDoc(doc(employeeDb, 'stores', storeId, 'members', employeeUid), {
    active: true, status: 'active'
  }));

  const createdAt = (await getDoc(memberRef)).data().createdAt;
  await assertFails(updateDoc(doc(ownerDb, 'stores', storeId, 'members', employeeUid), {
    uid: employeeUid, role: 'manager', displayName: 'Employee',
    email: 'changed-address@example.test', active: true, status: 'active', createdAt
  }));
  await assertSucceeds(updateDoc(doc(ownerDb, 'stores', storeId, 'members', employeeUid), {
    uid: employeeUid, role: 'manager', displayName: 'Employee',
    email: 'role-change@example.test', active: true, status: 'active', createdAt
  }));
  await assertSucceeds(updateDoc(doc(ownerDb, 'stores', storeId, 'members', employeeUid), {
    uid: employeeUid, role: 'manager', displayName: 'Employee',
    email: 'role-change@example.test', active: false, status: 'suspended', createdAt
  }));

  await assertFails(updateDoc(doc(employeeDb, 'stores', storeId, 'members', employeeUid), {
    active: true, status: 'active'
  }));
  await assertFails(updateDoc(doc(ownerDb, 'stores', storeId, 'members', employeeUid), {
    uid: employeeUid, role: 'manager', displayName: 'Employee',
    email: 'role-change@example.test', active: false, status: 'pending', createdAt
  }));
  await assertFails(deleteDoc(doc(employeeDb, 'stores', storeId, 'members', employeeUid)));
});

test('employee membership creation requires every allowed field', async () => {
  const db = dbFor(ownerUid);
  await assertFails(setDoc(doc(db, 'stores', storeId, 'members', 'incomplete'), {
    uid: 'incomplete', role: 'cashier', displayName: 'Incomplete', active: true
  }));
  await assertSucceeds(setDoc(doc(db, 'stores', storeId, 'members', 'complete'), {
    uid: 'complete', role: 'cashier', displayName: 'Complete',
    email: 'complete@example.test', active: false, status: 'pending', createdAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'members', 'active-at-creation'), {
    uid: 'active-at-creation', role: 'cashier', displayName: 'Unverified',
    email: 'unverified-employee@example.test', active: true, status: 'active', createdAt: serverTimestamp()
  }));
});

test('only the invited verified employee can activate a pending membership', async () => {
  const pendingUid = 'pending-employee';
  const ownerDb = dbFor(ownerUid);
  const memberRef = doc(ownerDb, 'stores', storeId, 'members', pendingUid);
  await assertSucceeds(setDoc(memberRef, {
    uid: pendingUid, role: 'cashier', displayName: 'Pending Employee',
    email: 'pending@example.test', active: false, status: 'pending', createdAt: serverTimestamp()
  }));

  const unverifiedEmployeeDb = dbFor(pendingUid, false);
  await assertFails(updateDoc(doc(unverifiedEmployeeDb, 'stores', storeId, 'members', pendingUid), {
    active: true, status: 'active'
  }));

  const wrongEmailDb = env.authenticatedContext(pendingUid, {
    email_verified: true, email: 'attacker@example.test'
  }).firestore();
  await assertFails(updateDoc(doc(wrongEmailDb, 'stores', storeId, 'members', pendingUid), {
    active: true, status: 'active'
  }));

  const verifiedEmployeeDb = env.authenticatedContext(pendingUid, {
    email_verified: true, email: 'pending@example.test'
  }).firestore();
  await assertSucceeds(updateDoc(doc(verifiedEmployeeDb, 'stores', storeId, 'members', pendingUid), {
    active: true, status: 'active'
  }));
  await assertFails(updateDoc(doc(verifiedEmployeeDb, 'stores', storeId, 'members', pendingUid), {
    role: 'manager'
  }));
});

test('owner cannot activate or suspend a pending employee', async () => {
  const ownerDb = dbFor(ownerUid);
  const pendingUid = 'pending-suspend';
  const memberRef = doc(ownerDb, 'stores', storeId, 'members', pendingUid);
  await assertSucceeds(setDoc(memberRef, {
    uid: pendingUid, role: 'cashier', displayName: 'Pending',
    email: 'pending-suspend@example.test', active: false, status: 'pending', createdAt: serverTimestamp()
  }));
  const createdAt = (await getDoc(memberRef)).data().createdAt;
  await assertFails(updateDoc(memberRef, {
    uid: pendingUid, role: 'cashier', displayName: 'Pending',
    email: 'pending-suspend@example.test', active: true, status: 'active', createdAt
  }));
  await assertFails(updateDoc(memberRef, {
    uid: pendingUid, role: 'cashier', displayName: 'Pending',
    email: 'pending-suspend@example.test', active: false, status: 'suspended', createdAt
  }));
});

test('cashier cannot delete sales or edit sales', async () => {
  const db = dbFor(cashierUid);
  await assertFails(deleteDoc(doc(db, 'stores', storeId, 'sales', 's1')));
  await assertFails(updateDoc(doc(db, 'stores', storeId, 'sales', 's1'), { total: 1 }));
});


test('supplier records are owner/manager managed and require monotonic revisions', async () => {
  const ownerDb = dbFor(ownerUid);
  const supplierRef = doc(ownerDb, 'stores', storeId, 'suppliers', 'supplier-1');
  await assertSucceeds(setDoc(supplierRef, {
    id: 'supplier-1', name: 'Grossiste', active: true
  }));
  await assertSucceeds(updateDoc(supplierRef, {
    id: 'supplier-1', name: 'Grossiste modifié', active: true, revision: 1
  }));
  await assertFails(updateDoc(supplierRef, {
    id: 'supplier-1', name: 'Écrasement obsolète', active: true, revision: 1
  }));

  const cashierDb = dbFor(cashierUid);
  await assertSucceeds(getDoc(doc(cashierDb, 'stores', storeId, 'suppliers', 'supplier-1')));
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'suppliers', 'supplier-2'), {
    id: 'supplier-2', name: 'Interdit'
  }));
  await assertFails(deleteDoc(supplierRef));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'suppliers', 'wrong-key'), {
    id: 'supplier-3', name: 'Identité incohérente'
  }));
});

test('stock movements are append-only and scoped to the active boutique', async () => {
  const db = dbFor(cashierUid);
  const movement = {
    id: 'move-sale-1', productId: 'p1', quantityDelta: -2,
    reason: 'sale', referenceId: 'sale-1',
    createdAt: new Date().toISOString(), createdBy: cashierUid
  };
  const movementRef = doc(db, 'stores', storeId, 'stockMovements', movement.id);
  await assertSucceeds(setDoc(movementRef, movement));
  await assertFails(updateDoc(movementRef, { quantityDelta: -3 }));
  await assertFails(deleteDoc(movementRef));
  await assertFails(setDoc(doc(db, 'stores', storeId, 'stockMovements', 'forged'), {
    ...movement, id: 'different-id'
  }));
});


test('document identity must match its Firestore key, including technical sales syncId', async () => {
  const ownerDb = dbFor(ownerUid);
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'products', 'product-key'), {
    id: 'different-product-id', name: 'Mismatch'
  }));
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'sales', 'sale-sync-key'),
    validSale('VTE-2026-0042', { syncId: 'sale-sync-key' })));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'sales', 'wrong-sync-key'), {
    id: 'VTE-2026-0043', syncId: 'another-sync-key', total: 100
  }));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'expenses', 'expense-key'), {
    id: 'different-expense-id', amount: 100
  }));
});

test('settings deletion is denied and cashiers cannot read expenses', async () => {
  const ownerDb = dbFor(ownerUid);
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'settings', 'main'), {
    boutiqueName: 'Boutique test'
  }));
  await assertFails(deleteDoc(doc(ownerDb, 'stores', storeId, 'settings', 'main')));
  const cashierDb = dbFor(cashierUid);
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'expenses', 'e1')));
});

test('Firebase adapter creates once and treats an identical retry as idempotent', async () => {
  const db = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(db);
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  const mutation = {
    id: 'job-product-1', storeId, entity: 'products', operation: 'create',
    documentId: 'adapter-product-1',
    payload: { id: 'adapter-product-1', name: 'Produit test', stockQuantity: 4 },
    createdAt: new Date().toISOString(), attempts: 0
  };

  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  const saved = await getDoc(doc(db, 'stores', storeId, 'products', mutation.documentId));
  assert.deepEqual(saved.data(), mutation.payload);
});

test('Firebase adapter synchronizes supplier creation and revision-checked updates', async () => {
  const db = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(db);
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  const target = doc(db, 'stores', storeId, 'suppliers', 'adapter-supplier');
  const createMutation = {
    id: 'job-supplier-create', storeId, entity: 'suppliers', operation: 'create',
    documentId: 'adapter-supplier',
    payload: { id: 'adapter-supplier', name: 'Fournisseur initial', active: true },
    createdAt: new Date().toISOString(), attempts: 0
  };
  await assertSucceeds(adapter.apply(createMutation, actor));
  const updateMutation = {
    id: 'job-supplier-update-1', storeId, entity: 'suppliers', operation: 'update',
    documentId: 'adapter-supplier', expectedRevision: 0,
    basePayload: createMutation.payload,
    payload: { ...createMutation.payload, name: 'Fournisseur modifié', revision: 1 },
    createdAt: new Date().toISOString(), attempts: 0
  };
  await assertSucceeds(adapter.apply(updateMutation, actor));
  await assertSucceeds(adapter.apply(updateMutation, actor));
  assert.equal((await getDoc(target)).data().name, 'Fournisseur modifié');
});

test('Firebase adapter rejects a conflicting create without overwriting existing data', async () => {
  const db = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(db);
  const target = doc(db, 'stores', storeId, 'products', 'already-exists');
  await setDoc(target, { id: 'already-exists', name: 'Valeur originale' });

  const mutation = {
    id: 'job-conflict-1', storeId, entity: 'products', operation: 'create',
    documentId: 'already-exists',
    payload: { id: 'already-exists', name: 'Valeur concurrente' },
    createdAt: new Date().toISOString(), attempts: 0
  };
  await assert.rejects(adapter.apply(mutation, {
    uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true
  }), /Conflit de création/);

  const saved = await getDoc(target);
  assert.equal(saved.data().name, 'Valeur originale');
});

test('Firebase adapter applies a versioned product update and accepts an identical retry', async () => {
  const db = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(db);
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  const target = doc(db, 'stores', storeId, 'products', 'versioned-product');
  await setDoc(target, { id: 'versioned-product', name: 'Avant', stockQuantity: 3 });

  const mutation = {
    id: 'job-product-update-1', storeId, entity: 'products', operation: 'update',
    documentId: 'versioned-product', expectedRevision: 0,
    payload: { id: 'versioned-product', name: 'Après', stockQuantity: 3 },
    createdAt: new Date().toISOString(), attempts: 0
  };
  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  const saved = await getDoc(target);
  assert.deepEqual(saved.data(), {
    id: 'versioned-product', name: 'Après', stockQuantity: 3, revision: 1
  });
});

test('Firebase adapter version-controls customer updates for an authorized cashier', async () => {
  const db = dbFor(cashierUid);
  const adapter = createFirebaseSyncAdapter(db);
  const target = doc(db, 'stores', storeId, 'customers', 'versioned-customer');
  const before = validCustomer('versioned-customer');
  await setDoc(target, before);
  await assertSucceeds(adapter.apply({
    id: 'job-customer-update', storeId, entity: 'customers', operation: 'update',
    documentId: 'versioned-customer', expectedRevision: 0,
    payload: { ...before, name: 'Client après' },
    createdAt: new Date().toISOString(), attempts: 0
  }, { uid: cashierUid, emailVerified: true, storeId, role: 'cashier', active: true }));
  assert.deepEqual((await getDoc(target)).data(), {
    ...before, name: 'Client après', revision: 1
  });
});

test('Firestore rules reject product and customer updates that do not advance revision', async () => {
  const db = dbFor(ownerUid);
  const productRef = doc(db, 'stores', storeId, 'products', 'revision-guard-product');
  const customerRef = doc(db, 'stores', storeId, 'customers', 'revision-guard-customer');
  await setDoc(productRef, { id: 'revision-guard-product', name: 'P', revision: 4 });
  await setDoc(customerRef, validCustomer('revision-guard-customer', { name: 'C', revision: 2 }));
  await assertFails(updateDoc(productRef, { name: 'Bypass sans révision' }));
  await assertFails(updateDoc(customerRef, { name: 'Bypass sans révision' }));
  await assertSucceeds(updateDoc(productRef, { name: 'Révision valide', revision: 5 }));
  await assertSucceeds(updateDoc(customerRef, { ...validCustomer('revision-guard-customer', { name: 'Révision valide', revision: 3 }), createdAt: (await getDoc(customerRef)).data().createdAt }));
});

test('Firebase adapter rejects a stale product update without overwriting the newer revision', async () => {
  const db = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(db);
  const target = doc(db, 'stores', storeId, 'products', 'stale-product');
  await setDoc(target, { id: 'stale-product', name: 'Version distante', revision: 2 });
  await assert.rejects(adapter.apply({
    id: 'job-stale-update', storeId, entity: 'products', operation: 'update',
    documentId: 'stale-product', expectedRevision: 1,
    payload: { id: 'stale-product', name: 'Écrasement interdit' },
    createdAt: new Date().toISOString(), attempts: 0
  }, { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true }), /Conflit de révision/);
  assert.equal((await getDoc(target)).data().name, 'Version distante');
});

test('Firebase adapter keeps deletes disabled and requires an expected revision for updates', async () => {
  const adapter = createFirebaseSyncAdapter(dbFor(ownerUid));
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  await assert.rejects(adapter.apply({
    id: 'job-delete', storeId, entity: 'products', operation: 'delete',
    documentId: 'p1', createdAt: new Date().toISOString(), attempts: 0
  }, actor), /modifications versionnées/);
  await assert.rejects(adapter.apply({
    id: 'job-update-no-revision', storeId, entity: 'products', operation: 'update',
    documentId: 'p1', payload: { id: 'p1', name: 'Nouveau' },
    createdAt: new Date().toISOString(), attempts: 0
  }, actor), /Révision attendue absente/);
});

test('Firebase adapter cannot bypass Firestore role rules', async () => {
  const adapter = createFirebaseSyncAdapter(dbFor(cashierUid));
  const mutation = {
    id: 'job-cashier-product', storeId, entity: 'products', operation: 'create',
    documentId: 'forbidden-product',
    payload: { id: 'forbidden-product', name: 'Interdit' },
    createdAt: new Date().toISOString(), attempts: 0
  };
  await assert.rejects(adapter.apply(mutation, {
    uid: cashierUid, emailVerified: true, storeId, role: 'cashier', active: true
  }));
});

test('membership lookup is limited to verified matching email, own record, or owner listing', async () => {
  const ownerDb = dbFor(ownerUid);
  const cashierDb = dbFor(cashierUid);
  const unverifiedCashierDb = dbFor(cashierUid, false);
  const wrongEmailCashierDb = env.authenticatedContext(cashierUid, {
    email_verified: true, email: 'attacker@example.test'
  }).firestore();

  await assertSucceeds(getDoc(doc(ownerDb, 'stores', storeId, 'members', ownerUid)));
  await assertSucceeds(getDoc(doc(cashierDb, 'stores', storeId, 'members', cashierUid)));
  await assertFails(getDoc(doc(unverifiedCashierDb, 'stores', storeId, 'members', cashierUid)));
  await assertFails(getDoc(doc(wrongEmailCashierDb, 'stores', storeId, 'members', cashierUid)));
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'members', ownerUid)));
  await assertSucceeds(getDoc(doc(ownerDb, 'stores', storeId, 'members', cashierUid)));
  await assertSucceeds(getDocs(collection(ownerDb, 'stores', storeId, 'members')));
  await assertFails(getDoc(doc(cashierDb, 'stores', otherOwnerUid, 'members', otherOwnerUid)));
  await assertFails(getDocs(collection(cashierDb, 'stores', storeId, 'members')));
});


test('owner can create an email invitation and only the matching verified email can read it', async () => {
  const ownerDb = dbFor(ownerUid);
  const invitationRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-email-1');
  await assertSucceeds(setDoc(invitationRef, {
    email: 'new-employee@example.test',
    displayName: 'New Employee',
    role: 'cashier',
    status: 'pending',
    createdBy: ownerUid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));

  const matching = env.authenticatedContext('new-employee', {
    email_verified: true, email: 'new-employee@example.test'
  }).firestore();
  const wrongEmail = env.authenticatedContext('attacker', {
    email_verified: true, email: 'attacker@example.test'
  }).firestore();
  const unverified = env.authenticatedContext('new-employee', {
    email_verified: false, email: 'new-employee@example.test'
  }).firestore();
  await assertSucceeds(getDoc(doc(matching, 'stores', storeId, 'invitations', 'invite-email-1')));
  await assertFails(getDoc(doc(wrongEmail, 'stores', storeId, 'invitations', 'invite-email-1')));
  await assertFails(getDoc(doc(unverified, 'stores', storeId, 'invitations', 'invite-email-1')));
});

test('verified invitee accepts once and creates membership atomically', async () => {
  const ownerDb = dbFor(ownerUid);
  const invitationRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-accept-1');
  await assertSucceeds(setDoc(invitationRef, {
    email: 'accept-me@example.test', displayName: 'Accepted Employee',
    role: 'manager', status: 'pending', createdBy: ownerUid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));

  const employeeDb = env.authenticatedContext('accepted-employee', {
    email_verified: true, email: 'accept-me@example.test'
  }).firestore();
  const memberRef = doc(employeeDb, 'stores', storeId, 'members', 'accepted-employee');
  await assertSucceeds(runTransaction(employeeDb, async (transaction) => {
    const invitation = await transaction.get(doc(employeeDb, 'stores', storeId, 'invitations', 'invite-accept-1'));
    const memberSnapshot = await transaction.get(memberRef);
    assert.equal(invitation.data().status, 'pending');
    assert.equal(memberSnapshot.exists(), false);
    transaction.set(memberRef, {
      uid: 'accepted-employee', role: 'manager', displayName: 'Accepted Employee',
      email: 'accept-me@example.test', active: true, status: 'active',
      createdAt: serverTimestamp(), invitationId: 'invite-accept-1'
    });
    transaction.update(doc(employeeDb, 'stores', storeId, 'invitations', 'invite-accept-1'), {
      status: 'accepted', acceptedBy: 'accepted-employee', acceptedAt: serverTimestamp()
    });
  }));
  await assertSucceeds(getDoc(memberRef));
  await assertFails(updateDoc(doc(employeeDb, 'stores', storeId, 'invitations', 'invite-accept-1'), {
    status: 'accepted', acceptedBy: 'accepted-employee', acceptedAt: serverTimestamp()
  }));
});

test('expired or revoked invitations cannot be read or accepted', async () => {
  const ownerDb = dbFor(ownerUid);
  const expiredRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-expired');
  const revokedRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-revoked');
  const base = {
    email: 'employee-expired@example.test', displayName: 'Employee',
    role: 'cashier', createdBy: ownerUid, createdAt: serverTimestamp()
  };
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'stores', storeId, 'invitations', 'invite-expired'), {
      ...base, status: 'pending', expiresAt: Timestamp.fromMillis(Date.now() - 1000)
    });
  });
  await assertFails(getDoc(doc(env.authenticatedContext('expired', {
    email_verified: true, email: 'employee-expired@example.test'
  }).firestore(), 'stores', storeId, 'invitations', 'invite-expired')));

  await assertSucceeds(setDoc(revokedRef, {
    ...base, status: 'pending', expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));
  await assertSucceeds(updateDoc(revokedRef, { status: 'revoked' }));
  await assertFails(getDoc(doc(env.authenticatedContext('revoked', {
    email_verified: true, email: 'employee-expired@example.test'
  }).firestore(), 'stores', storeId, 'invitations', 'invite-revoked')));
});


test('only the owner can list invitations and revoke a pending invitation', async () => {
  const ownerDb = dbFor(ownerUid);
  const invitationRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-revoke-owner');
  await assertSucceeds(setDoc(invitationRef, {
    email: 'revoke-me@example.test', displayName: 'Revoke Me',
    role: 'cashier', status: 'pending', createdBy: ownerUid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));

  await assertSucceeds(getDocs(collection(ownerDb, 'stores', storeId, 'invitations')));
  await assertSucceeds(updateDoc(invitationRef, { status: 'revoked' }));
  await assertFails(updateDoc(invitationRef, { status: 'pending' }));

  const employeeDb = env.authenticatedContext('revoke-me', {
    email_verified: true, email: 'revoke-me@example.test'
  }).firestore();
  await assertFails(getDocs(collection(employeeDb, 'stores', storeId, 'invitations')));
  await assertFails(updateDoc(doc(employeeDb, 'stores', storeId, 'invitations', 'invite-revoke-owner'), {
    status: 'revoked'
  }));
});

test('an accepted invitation cannot be revoked by the owner', async () => {
  const ownerDb = dbFor(ownerUid);
  const invitationRef = doc(ownerDb, 'stores', storeId, 'invitations', 'invite-already-accepted');
  await assertSucceeds(setDoc(invitationRef, {
    email: 'already-accepted@example.test', displayName: 'Accepted',
    role: 'manager', status: 'pending', createdBy: ownerUid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));
  await env.withSecurityRulesDisabled(async (context) => {
    await updateDoc(doc(context.firestore(), 'stores', storeId, 'invitations', 'invite-already-accepted'), {
      status: 'accepted', acceptedBy: 'already-accepted', acceptedAt: new Date()
    });
  });
  await assertFails(updateDoc(invitationRef, { status: 'revoked' }));
});


test('invitation acceptance rejects a mismatched email and owner-forged activation', async () => {
  const ownerDb = dbFor(ownerUid);
  const invitationId = 'invite-wrong-email';
  const invitationRef = doc(ownerDb, 'stores', storeId, 'invitations', invitationId);
  await assertSucceeds(setDoc(invitationRef, {
    email: 'intended@example.test',
    displayName: 'Intended Employee',
    role: 'cashier',
    status: 'pending',
    createdBy: ownerUid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000)
  }));

  const wrongAccountUid = 'wrong-account';
  const wrongEmailDb = env.authenticatedContext(wrongAccountUid, {
    email_verified: true,
    email: 'attacker@example.test'
  }).firestore();
  const wrongMemberRef = doc(wrongEmailDb, 'stores', storeId, 'members', wrongAccountUid);

  await assertFails(runTransaction(wrongEmailDb, async (transaction) => {
    const currentInvitation = await transaction.get(
      doc(wrongEmailDb, 'stores', storeId, 'invitations', invitationId)
    );
    const currentMember = await transaction.get(wrongMemberRef);
    assert.equal(currentInvitation.data().status, 'pending');
    assert.equal(currentMember.exists(), false);
    transaction.set(wrongMemberRef, {
      uid: wrongAccountUid,
      role: 'cashier',
      displayName: 'Attacker',
      email: 'intended@example.test',
      active: true,
      status: 'active',
      createdAt: serverTimestamp(),
      invitationId
    });
    transaction.update(doc(wrongEmailDb, 'stores', storeId, 'invitations', invitationId), {
      status: 'accepted',
      acceptedBy: wrongAccountUid,
      acceptedAt: serverTimestamp()
    });
  }));

  await assertFails(updateDoc(invitationRef, {
    status: 'accepted',
    acceptedBy: ownerUid,
    acceptedAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'members', 'owner-forged-employee'), {
    uid: 'owner-forged-employee',
    role: 'cashier',
    displayName: 'Forged Employee',
    email: 'forged@example.test',
    active: true,
    status: 'active',
    createdAt: serverTimestamp(),
    invitationId
  }));

  const unchanged = await getDoc(invitationRef);
  assert.equal(unchanged.data().status, 'pending');
});

test('cross-tenant collection queries and writes are denied, not only direct document reads', async () => {
  const ownerDb = dbFor(ownerUid);
  const otherStoreProduct = doc(ownerDb, 'stores', otherOwnerUid, 'products', 'foreign-product');

  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'stores', otherOwnerUid, 'products', 'foreign-product'), {
      id: 'foreign-product', name: 'Private inventory'
    });
  });

  await assertFails(getDocs(collection(ownerDb, 'stores', otherOwnerUid, 'products')));
  await assertFails(updateDoc(otherStoreProduct, { name: 'Tampered' }));
  await assertFails(deleteDoc(otherStoreProduct));
  await assertFails(getDocs(collection(ownerDb, 'stores')));
});

test('employees cannot enumerate another boutique or enumerate their own membership directory', async () => {
  const employeeDb = dbFor(managerUid);

  await assertFails(getDocs(collection(employeeDb, 'stores', otherOwnerUid, 'members')));
  await assertFails(getDocs(collection(employeeDb, 'stores', storeId, 'members')));
  await assertFails(getDocs(collection(employeeDb, 'stores', otherOwnerUid, 'products')));
});

test('an owner cannot use a collection query to enumerate another boutique', async () => {
  const otherOwnerDb = dbFor(otherOwnerUid);

  await assertFails(getDocs(collection(otherOwnerDb, 'stores', storeId, 'products')));
  await assertFails(getDocs(collection(otherOwnerDb, 'stores', storeId, 'members')));
});


test('Firebase adapter creates append-only stock movement events with verified actor identity', async () => {
  const db = dbFor(cashierUid);
  const adapter = createFirebaseSyncAdapter(db);
  const actor = { uid: cashierUid, emailVerified: true, storeId, role: 'cashier', active: true };
  const movement = {
    id: 'adapter-movement-1',
    productId: 'product-stock-1',
    quantityDelta: -2,
    reason: 'sale',
    referenceId: 'sale-1',
    createdAt: new Date().toISOString(),
    createdBy: cashierUid
  };
  const mutation = {
    id: 'job-stock-movement-1',
    storeId,
    entity: 'stockMovements',
    operation: 'create',
    documentId: movement.id,
    payload: movement,
    createdAt: new Date().toISOString(),
    attempts: 0
  };

  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  const saved = await getDoc(doc(db, 'stores', storeId, 'stockMovements', movement.id));
  assert.deepEqual(saved.data(), movement);

  await assert.rejects(adapter.apply({
    ...mutation,
    id: 'job-stock-movement-forged',
    documentId: 'forged-movement',
    payload: { ...movement, id: 'forged-movement', createdBy: ownerUid }
  }, actor), /auteur du mouvement/);
});


test('supplier financial aggregates are immutable and restricted to the boutique owner and manager', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const cashierDb = dbFor(cashierUid);
  const operation = {
    id: 'SP-rule-1',
    operation: 'payment',
    supplierId: 'supplier-1',
    transaction: {
      id: 'SP-rule-1', supplierId: 'supplier-1',
      date: new Date().toISOString(), type: 'payment',
      amount: 10, currency: 'USD', exchangeRateUsed: 2800,
      amountFC: 28000, paymentMethod: 'cash', allocations: [],
      createdBy: ownerUid
    },
    ledgerEntries: [{
      id: 'SP-rule-1-credit', supplierId: 'supplier-1',
      type: 'payment', sourceId: 'SP-rule-1',
      date: new Date().toISOString(), currency: 'USD', amount: 10,
      exchangeRateUsed: 2800, amountFC: 28000,
      balanceDeltaFC: -28000, createdBy: ownerUid
    }],
    createdAt: new Date().toISOString(),
    createdBy: ownerUid
  };

  const ownerRef = doc(ownerDb, 'stores', storeId, 'supplierFinancialOperations', operation.id);
  await assertSucceeds(setDoc(ownerRef, operation));
  await assertSucceeds(getDoc(ownerRef));
  await assertFails(updateDoc(ownerRef, { createdAt: new Date().toISOString() }));
  await assertFails(deleteDoc(ownerRef));

  const managerOperation = {
    ...operation,
    id: 'SP-rule-manager',
    transaction: { ...operation.transaction, id: 'SP-rule-manager', createdBy: managerUid },
    ledgerEntries: [{ ...operation.ledgerEntries[0], id: 'SP-rule-manager-credit', sourceId: 'SP-rule-manager', createdBy: managerUid }],
    createdBy: managerUid
  };
  await assertSucceeds(setDoc(doc(managerDb, 'stores', storeId, 'supplierFinancialOperations', managerOperation.id), managerOperation));

  const cashierOperation = {
    ...operation,
    id: 'SP-rule-cashier',
    transaction: { ...operation.transaction, id: 'SP-rule-cashier', createdBy: cashierUid },
    ledgerEntries: [{ ...operation.ledgerEntries[0], id: 'SP-rule-cashier-credit', sourceId: 'SP-rule-cashier', createdBy: cashierUid }],
    createdBy: cashierUid
  };
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'supplierFinancialOperations', cashierOperation.id), cashierOperation));
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'supplierFinancialOperations', operation.id)));
  await assertFails(getDoc(doc(ownerDb, 'stores', otherOwnerUid, 'supplierFinancialOperations', operation.id)));

  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'supplierFinancialOperations', 'forged'), {
    ...operation, id: 'forged', transaction: { ...operation.transaction, id: 'different-id' }
  }));
});


test('purchase receipt events are append-only and restricted to owner and manager', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const cashierDb = dbFor(cashierUid);
  const receipt = {
    id: 'receipt-rule-1', idempotencyKey: 'purchase-receipt:po-rule:one',
    purchaseOrderId: 'po-rule', supplierId: 'supplier-1',
    receivedAt: new Date().toISOString(), items: [{ productId: 'p1', quantityReceived: 2 }]
  };
  const order = { id: 'po-rule', supplierId: 'supplier-1', status: 'partially_received' };
  const operation = {
    id: receipt.idempotencyKey, idempotencyKey: receipt.idempotencyKey,
    receipt, order, products: [{ id: 'p1', stockQuantity: 12, revision: 2 }],
    productsBefore: { p1: { id: 'p1', stockQuantity: 10, revision: 1 } },
    productsAfter: { p1: { id: 'p1', stockQuantity: 12, revision: 2, lastStockOperationId: receipt.idempotencyKey } },
    stockDeltas: { p1: 2 },
    stockMovements: [{ id: 'restock-rule-1', productId: 'p1', quantityDelta: 2, reason: 'restock',
      referenceId: receipt.id, createdAt: receipt.receivedAt, createdBy: ownerUid }],
    ledgerEntry: { id: 'goods-received:receipt-rule-1', sourceId: receipt.id, supplierId: 'supplier-1' },
    createdAt: receipt.receivedAt, createdBy: ownerUid
  };
  const ownerRef = doc(ownerDb, 'stores', storeId, 'purchaseReceiptOperations', operation.id);
  await assertSucceeds(setDoc(ownerRef, operation));
  await assertSucceeds(getDoc(ownerRef));
  await assertFails(updateDoc(ownerRef, { createdAt: new Date().toISOString() }));
  await assertFails(deleteDoc(ownerRef));
  const managerOperation = { ...operation, id: 'purchase-receipt:po-rule:manager',
    idempotencyKey: 'purchase-receipt:po-rule:manager',
    receipt: { ...receipt, idempotencyKey: 'purchase-receipt:po-rule:manager' }, createdBy: managerUid };
  await assertSucceeds(setDoc(doc(managerDb, 'stores', storeId, 'purchaseReceiptOperations', managerOperation.id), managerOperation));
  const cashierOperation = { ...operation, id: 'purchase-receipt:po-rule:cashier',
    idempotencyKey: 'purchase-receipt:po-rule:cashier',
    receipt: { ...receipt, idempotencyKey: 'purchase-receipt:po-rule:cashier' }, createdBy: cashierUid };
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'purchaseReceiptOperations', cashierOperation.id), cashierOperation));
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'purchaseReceiptOperations', operation.id)));
  await assertFails(getDoc(doc(ownerDb, 'stores', otherOwnerUid, 'purchaseReceiptOperations', operation.id)));
});

test('purchase receipt adapter atomically updates remote product stock and appends its restock movement', async () => {
  const ownerDb = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(ownerDb);
  const createdAt = new Date().toISOString();
  const receipt = {
    id: 'receipt-atomic-1', idempotencyKey: 'purchase-receipt:po-atomic:one',
    purchaseOrderId: 'po-atomic', supplierId: 'supplier-atomic',
    receivedAt: createdAt, currency: 'FC', exchangeRateUsed: 1,
    items: [{ productId: 'p-atomic', productName: 'Produit', quantityReceived: 3, unitCost: 4, unitCostFC: 4, lineTotalFC: 12 }]
  };
  const order = {
    id: 'po-atomic', supplierId: 'supplier-atomic', status: 'partially_received',
    currency: 'FC', exchangeRateUsed: 1, items: [{ productId: 'p-atomic', orderedQuantity: 5, receivedQuantity: 3 }]
  };
  const productBefore = { id: 'p-atomic', name: 'Produit', stockQuantity: 2, purchasePrice: 4, revision: 0 };
  const productAfter = { ...productBefore, stockQuantity: 5, revision: 1, lastStockOperationId: receipt.idempotencyKey };
  const ledgerEntry = {
    id: 'goods-received:receipt-atomic-1', supplierId: 'supplier-atomic',
    purchaseOrderId: 'po-atomic', sourceId: 'receipt-atomic-1', balanceDeltaFC: 12
  };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', 'p-atomic'), productBefore));
  const mutation = buildPurchaseReceiptSyncMutation({
    storeId, actorUid: ownerUid, receipt, order, products: [productAfter],
    productsBefore: [productBefore], ledgerEntry
  });
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  const savedProduct = await getDoc(doc(ownerDb, 'stores', storeId, 'products', 'p-atomic'));
  assert.deepEqual(savedProduct.data(), productAfter);
  const movementId = 'restock:' + receipt.idempotencyKey + ':p-atomic';
  const savedMovement = await getDoc(doc(ownerDb, 'stores', storeId, 'stockMovements', movementId));
  assert.equal(savedMovement.data().quantityDelta, 3);
  const savedOperation = await getDoc(doc(ownerDb, 'stores', storeId, 'purchaseReceiptOperations', receipt.idempotencyKey));
  assert.equal(savedOperation.data().createdBy, ownerUid);
});

test('stock adjustment adapter atomically updates the product and writes its immutable movement', async () => {
  const ownerDb = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(ownerDb);
  const createdAt = new Date().toISOString();
  const productBefore = {
    id: 'adjust-product-1', name: 'Produit', sku: 'ADJ-1', barcode: '', category: 'Divers',
    purchasePrice: 5, salePrice: 8, stockQuantity: 10, minStockThreshold: 2,
    unit: 'piece', revision: 0, createdAt
  };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', productBefore.id), productBefore));
  const mutation = buildStockAdjustmentMutation({
    storeId, actorUid: ownerUid, productBefore, delta: -2,
    reason: 'Casse constatée', createdAt, operationId: 'stock-adjustment-rule-1'
  });
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  const product = await getDoc(doc(ownerDb, 'stores', storeId, 'products', productBefore.id));
  assert.equal(product.data().stockQuantity, 8);
  assert.equal(product.data().revision, 1);
  const movementId = 'adjustment:stock-adjustment-rule-1:adjust-product-1';
  const movement = await getDoc(doc(ownerDb, 'stores', storeId, 'stockMovements', movementId));
  assert.equal(movement.data().quantityDelta, -2);
  const event = await getDoc(doc(ownerDb, 'stores', storeId, 'stockAdjustmentOperations', 'stock-adjustment-rule-1'));
  assert.equal(event.data().reason, 'Casse constatée');

  const staleMutation = buildStockAdjustmentMutation({
    storeId, actorUid: ownerUid, productBefore, delta: 1,
    reason: 'Ajustement préparé sur un ancien stock', createdAt,
    operationId: 'stock-adjustment-stale-1'
  });
  await assert.rejects(adapter.apply(staleMutation, actor), /Conflit de stock/);
});

test('cashier cannot create a stock adjustment operation', async () => {
  const cashierDb = dbFor(cashierUid);
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'stockAdjustmentOperations', 'forbidden-adjustment'), {
    id: 'forbidden-adjustment', productId: 'p1', createdBy: cashierUid, createdAt: new Date().toISOString()
  }));
});

test('physical stocktake atomically corrects multiple products and is idempotent', async () => {
  const ownerDb = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(ownerDb);
  const createdAt = new Date().toISOString();
  const products = [
    { id: 'stocktake-p1', name: 'Riz', sku: 'R1', barcode: '', category: 'Alimentaire',
      purchasePrice: 2, salePrice: 3, stockQuantity: 10, minStockThreshold: 1, unit: 'kg', revision: 2, createdAt },
    { id: 'stocktake-p2', name: 'Huile', sku: 'H1', barcode: '', category: 'Alimentaire',
      purchasePrice: 4, salePrice: 6, stockQuantity: 5, minStockThreshold: 1, unit: 'L', revision: 0, createdAt }
  ];
  for (const product of products) {
    await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', product.id), product));
  }
  const mutation = buildStocktakeMutation({
    storeId, actorUid: ownerUid, products,
    counts: [{ productId: 'stocktake-p1', countedQuantity: 8 }, { productId: 'stocktake-p2', countedQuantity: 5 }],
    reason: 'Inventaire de contrôle', createdAt, operationId: 'stocktake-atomic-1'
  });
  const actor = { uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true };
  await assertSucceeds(adapter.apply(mutation, actor));
  await assertSucceeds(adapter.apply(mutation, actor));
  assert.equal((await getDoc(doc(ownerDb, 'stores', storeId, 'products', 'stocktake-p1'))).data().stockQuantity, 8);
  assert.equal((await getDoc(doc(ownerDb, 'stores', storeId, 'products', 'stocktake-p2'))).data().stockQuantity, 5);
  const movement = await getDoc(doc(ownerDb, 'stores', storeId, 'stockMovements', 'stocktake:stocktake-atomic-1:stocktake-p1'));
  assert.equal(movement.data().quantityDelta, -2);
  assert.equal((await getDoc(doc(ownerDb, 'stores', storeId, 'stocktakeOperations', 'stocktake-atomic-1'))).data().changedProductCount, 1);
});

test('physical stocktake rejects stale snapshots and cashier access', async () => {
  const ownerDb = dbFor(ownerUid);
  const adapter = createFirebaseSyncAdapter(ownerDb);
  const createdAt = new Date().toISOString();
  const product = { id: 'stocktake-stale-p1', name: 'Produit', sku: 'S1', barcode: '',
    category: 'Divers', purchasePrice: 1, salePrice: 2, stockQuantity: 7,
    minStockThreshold: 0, unit: 'pièce', revision: 0, createdAt };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', product.id), product));
  const mutation = buildStocktakeMutation({
    storeId, actorUid: ownerUid, products: [product],
    counts: [{ productId: product.id, countedQuantity: 4 }],
    reason: 'Comptage', createdAt, operationId: 'stocktake-stale-1'
  });
  await assertSucceeds(updateDoc(doc(ownerDb, 'stores', storeId, 'products', product.id), {
    ...product, stockQuantity: 6, revision: 1
  }));
  await assert.rejects(adapter.apply(mutation, {
    uid: ownerUid, emailVerified: true, storeId, role: 'owner', active: true
  }), /Conflit de stock/);
  await assertFails(setDoc(doc(dbFor(cashierUid), 'stores', storeId, 'stocktakeOperations', 'cashier-stocktake'), {
    id: 'cashier-stocktake', reason: 'test', lines: [], productsBefore: {}, productsAfter: {},
    stockDeltas: {}, stockMovements: [], changedProductCount: 0, countedProductCount: 0,
    createdAt, createdBy: cashierUid
  }));
});

test('purchase order snapshots are append-only and restricted to owner and manager', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const cashierDb = dbFor(cashierUid);
  const order = {
    id: 'PO-rule-1', supplierId: 'supplier-1', supplierName: 'Supplier',
    orderDate: new Date().toISOString(), status: 'ordered', currency: 'USD',
    exchangeRateUsed: 2800,
    items: [{ productId: 'p1', productName: 'Product', sku: 'P1', unit: 'piece',
      orderedQuantity: 2, receivedQuantity: 0, unitCost: 10, lineTotal: 20 }],
    subtotal: 20, total: 20, createdAt: new Date().toISOString(), createdBy: 'cashier-local'
  };
  const operation = { id: order.id, order, createdAt: new Date().toISOString(), createdBy: ownerUid };
  const ownerRef = doc(ownerDb, 'stores', storeId, 'purchaseOrderOperations', order.id);
  await assertSucceeds(setDoc(ownerRef, operation));
  await assertSucceeds(getDoc(ownerRef));
  await assertFails(updateDoc(ownerRef, { createdAt: new Date().toISOString() }));
  await assertFails(deleteDoc(ownerRef));
  const managerOperation = { ...operation, id: 'PO-rule-manager', order: { ...order, id: 'PO-rule-manager' }, createdBy: managerUid };
  await assertSucceeds(setDoc(doc(managerDb, 'stores', storeId, 'purchaseOrderOperations', managerOperation.id), managerOperation));
  const cashierOperation = { ...operation, id: 'PO-rule-cashier', order: { ...order, id: 'PO-rule-cashier' }, createdBy: cashierUid };
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'purchaseOrderOperations', cashierOperation.id), cashierOperation));
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'purchaseOrderOperations', order.id)));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'purchaseOrderOperations', 'forged'), {
    ...operation, id: 'forged', order: { ...order, id: 'different' }
  }));
});


test('cashier commits a sale, customer debt and stock movement as one atomic sale operation', async () => {
  const ownerDb = dbFor(ownerUid);
  const cashierDb = dbFor(cashierUid);
  const customerId = 'customer-credit-1';
  const saleId = 'sale-operation-1';
  const customerBefore = validCustomer(customerId, {
    totalSpent: 0, ordersCount: 0, loyaltyPoints: 0, debtBalance: 0, revision: 0
  });
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'customers', customerId), customerBefore));

  const customerAfter = {
    ...customerBefore, totalSpent: 10, ordersCount: 1, loyaltyPoints: 2,
    debtBalance: 10, revision: 1
  };
  const productBefore = { id: 'p1', name: 'Produit', stockQuantity: 5, revision: 0 };
  const productAfter = { ...productBefore, stockQuantity: 4, revision: 1, lastStockOperationId: saleId };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', 'p1'), productBefore));
  const sale = validSale(saleId, {
    customerId, customerName: 'Client test', paymentMethod: 'credit',
    amountReceived: 0
  });
  const movement = {
    id: 'sale-sale-operation-1-p1', productId: 'p1', quantityDelta: -1,
    reason: 'sale', referenceId: saleId,
    createdAt: sale.date, createdBy: cashierUid
  };
  const operation = {
    id: saleId, sale, customerBefore, customerAfter,
    stockMovements: [movement],
    productsBefore: { p1: productBefore },
    productsAfter: { p1: productAfter },
    stockDeltas: { p1: -1 },
    createdAt: sale.date, createdBy: cashierUid
  };

  await assertSucceeds(runTransaction(cashierDb, async transaction => {
    transaction.update(doc(cashierDb, 'stores', storeId, 'customers', customerId), customerAfter);
    transaction.update(doc(cashierDb, 'stores', storeId, 'products', 'p1'), productAfter);
    transaction.set(doc(cashierDb, 'stores', storeId, 'sales', saleId), sale);
    transaction.set(doc(cashierDb, 'stores', storeId, 'stockMovements', movement.id), movement);
    transaction.set(doc(cashierDb, 'stores', storeId, 'saleOperations', saleId), operation);
  }));
});

test('manager refunds a sale atomically with customer reversal and stock reintegration', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const customerId = 'refund-customer-1';
  const saleId = 'refund-sale-atomic-1';
  const refundId = 'refund-event-atomic-1';
  const createdAt = new Date().toISOString();
  const customerBefore = validCustomer(customerId, {
    totalSpent: 10, ordersCount: 1, loyaltyPoints: 2, debtBalance: 0, revision: 1
  });
  const customerAfter = {
    ...customerBefore, totalSpent: 0, ordersCount: 0, loyaltyPoints: 0, revision: 2
  };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'customers', customerId), customerBefore));
  const productBefore = { id: 'p1', name: 'Produit', stockQuantity: 4, revision: 0 };
  const productAfter = { ...productBefore, stockQuantity: 5, revision: 1, lastStockOperationId: refundId };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', 'p1'), productBefore));
  const saleBefore = validSale(saleId, {
    customerId, customerName: 'Client test', total: 10, subtotal: 10,
    paymentMethod: 'especes', amountReceived: 10
  });
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'sales', saleId), saleBefore));
  const saleAfter = { ...saleBefore, status: 'refunded', refundOperationId: refundId };
  const movement = {
    id: 'refund-event-atomic-1-p1', productId: 'p1', quantityDelta: 1,
    reason: 'refund', referenceId: saleId, createdAt, createdBy: managerUid
  };
  const operation = {
    id: refundId, saleId, saleBefore, saleAfter,
    customerBefore, customerAfter, stockMovements: [movement],
    productsBefore: { p1: productBefore },
    productsAfter: { p1: productAfter },
    stockDeltas: { p1: 1 },
    createdAt, createdBy: managerUid
  };
  await assertSucceeds(runTransaction(managerDb, async tx => {
    tx.update(doc(managerDb, 'stores', storeId, 'products', 'p1'), productAfter);
    tx.update(doc(managerDb, 'stores', storeId, 'sales', saleId), saleAfter);
    tx.update(doc(managerDb, 'stores', storeId, 'customers', customerId), customerAfter);
    tx.set(doc(managerDb, 'stores', storeId, 'stockMovements', movement.id), movement);
    tx.set(doc(managerDb, 'stores', storeId, 'saleRefundOperations', refundId), operation);
  }));
  await assertSucceeds(getDoc(doc(managerDb, 'stores', storeId, 'saleRefundOperations', refundId)));
  await assertFails(updateDoc(doc(managerDb, 'stores', storeId, 'saleRefundOperations', refundId), { createdAt }));
});

test('sale cannot be marked refunded without a matching refund operation', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const saleId = 'refund-sale-without-event';
  const sale = validSale(saleId);
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'sales', saleId), sale));
  await assertFails(updateDoc(doc(managerDb, 'stores', storeId, 'sales', saleId), { status: 'refunded' }));
});

test('cashier cannot create a sale refund operation', async () => {
  const ownerDb = dbFor(ownerUid);
  const cashierDb = dbFor(cashierUid);
  const saleId = 'refund-sale-cashier-denied';
  const refundId = 'refund-event-cashier-denied';
  const sale = validSale(saleId);
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'sales', saleId), sale));
  const after = { ...sale, status: 'refunded', refundOperationId: refundId };
  const movement = {
    id: 'refund-event-cashier-denied-p1', productId: 'p1', quantityDelta: 1,
    reason: 'refund', referenceId: saleId, createdAt: new Date().toISOString(), createdBy: cashierUid
  };
  const operation = {
    id: refundId, saleId, saleBefore: sale, saleAfter: after,
    stockMovements: [movement], createdAt: movement.createdAt, createdBy: cashierUid
  };
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'saleRefundOperations', refundId), operation));
});

test('manager settles customer debt atomically with an immutable operation marker', async () => {
  const ownerDb = dbFor(ownerUid);
  const managerDb = dbFor(managerUid);
  const customerId = 'debt-customer-1';
  const operationId = 'debt-settlement-1';
  const createdAt = new Date().toISOString();
  const before = validCustomer(customerId, { debtBalance: 250, revision: 2 });
  const after = { ...before, debtBalance: 150, revision: 3 };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'customers', customerId), before));
  const transaction = {
    id: operationId, customerId, amount: 100,
    balanceBefore: 250, balanceAfter: 150,
    date: createdAt, cashierName: 'Gestionnaire', createdBy: managerUid
  };
  const operation = {
    id: operationId, customerId, amount: 100, transaction,
    customerBefore: before, customerAfter: after,
    createdAt, createdBy: managerUid
  };
  await assertSucceeds(runTransaction(managerDb, async tx => {
    tx.update(doc(managerDb, 'stores', storeId, 'customers', customerId), after);
    tx.set(doc(managerDb, 'stores', storeId, 'customerDebtOperations', operationId), operation);
  }));
  await assertSucceeds(getDoc(doc(managerDb, 'stores', storeId, 'customerDebtOperations', operationId)));
  await assertSucceeds(getDoc(doc(dbFor(cashierUid), 'stores', storeId, 'customerDebtOperations', operationId)));
  await assertFails(updateDoc(doc(managerDb, 'stores', storeId, 'customerDebtOperations', operationId), { amount: 90 }));
});

test('customer debt settlement rejects excess amounts and cashier creation', async () => {
  const ownerDb = dbFor(ownerUid);
  const cashierDb = dbFor(cashierUid);
  const customerId = 'debt-customer-2';
  const operationId = 'debt-settlement-invalid';
  const createdAt = new Date().toISOString();
  const before = validCustomer(customerId, { debtBalance: 50, revision: 0 });
  const after = { ...before, debtBalance: 0, revision: 1 };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'customers', customerId), before));
  const transaction = {
    id: operationId, customerId, amount: 80,
    balanceBefore: 50, balanceAfter: 0,
    date: createdAt, cashierName: 'Caissier', createdBy: cashierUid
  };
  const operation = {
    id: operationId, customerId, amount: 80, transaction,
    customerBefore: before, customerAfter: after,
    createdAt, createdBy: cashierUid
  };
  await assertFails(runTransaction(cashierDb, async tx => {
    tx.update(doc(cashierDb, 'stores', storeId, 'customers', customerId), after);
    tx.set(doc(cashierDb, 'stores', storeId, 'customerDebtOperations', operationId), operation);
  }));
  await assertFails(setDoc(doc(ownerDb, 'stores', storeId, 'customerDebtOperations', operationId), operation));
});

test('cashier cannot modify product stock without an atomic sale or refund event', async () => {
  const ownerDb = dbFor(ownerUid);
  const cashierDb = dbFor(cashierUid);
  const product = { id: 'stock-guard-product', name: 'Produit', stockQuantity: 5, revision: 0 };
  await assertSucceeds(setDoc(doc(ownerDb, 'stores', storeId, 'products', product.id), product));
  await assertFails(updateDoc(doc(cashierDb, 'stores', storeId, 'products', product.id), {
    ...product, stockQuantity: 4, revision: 1, lastStockOperationId: 'unbacked-operation'
  }));
});

test('sale operation marker cannot be created without the matching sale document', async () => {
  const cashierDb = dbFor(cashierUid);
  const saleId = 'sale-operation-orphan';
  const movement = {
    id: 'sale-sale-operation-orphan-p1', productId: 'p1', quantityDelta: -1,
    reason: 'sale', referenceId: saleId,
    createdAt: new Date().toISOString(), createdBy: cashierUid
  };
  const sale = validSale(saleId);
  await assertFails(setDoc(doc(cashierDb, 'stores', storeId, 'saleOperations', saleId), {
    id: saleId, sale, stockMovements: [movement],
    createdAt: sale.date, createdBy: cashierUid
  }));
});

test('cashier cannot read the owner-manager physical stocktake history', async () => {
  const cashierDb = dbFor(cashierUid);
  await assertFails(getDoc(doc(cashierDb, 'stores', storeId, 'stocktakeOperations', 'private-history-event')));
});
