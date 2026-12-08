import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminPinVerifier } from '../src/utils/adminPinCrypto.ts';
import { migrateCashierPin, verifyCashierPin } from '../src/utils/cashierPin.ts';

test('legacy cashier PIN is migrated to a salted verifier without plaintext', async () => {
  const legacyCashier = { id: 'c-1', name: 'Alice', pin: '0420', role: 'caissier', active: true };
  const migrated = await migrateCashierPin(legacyCashier);

  assert.equal(Object.hasOwn(migrated, 'pin'), false);
  assert.equal(migrated.pinVerifier?.algorithm, 'PBKDF2-SHA-256');
  assert.equal(await verifyCashierPin('0420', migrated), true);
  assert.equal(await verifyCashierPin('0000', migrated), false);
});

test('existing verifier is retained and any legacy plaintext field is stripped', async () => {
  const verifier = await createAdminPinVerifier('7931');
  const migrated = await migrateCashierPin({
    id: 'c-2',
    name: 'Benoit',
    pin: '1111',
    pinVerifier: verifier,
    role: 'caissier',
    active: true
  });

  assert.equal(Object.hasOwn(migrated, 'pin'), false);
  assert.deepEqual(migrated.pinVerifier, verifier);
  assert.equal(await verifyCashierPin('7931', migrated), true);
});

test('cashiers with no PIN remain unconfigured', async () => {
  const migrated = await migrateCashierPin({
    id: 'c-3',
    name: 'Aline',
    role: 'caissier',
    active: true
  });

  assert.equal(Object.hasOwn(migrated, 'pin'), false);
  assert.equal(migrated.pinVerifier, undefined);
  assert.equal(await verifyCashierPin('1234', migrated), false);
});

test('malformed legacy PIN fails migration instead of being silently discarded', async () => {
  await assert.rejects(
    migrateCashierPin({
      id: 'c-4',
      name: 'David',
      pin: '12ab',
      role: 'caissier',
      active: true
    }),
    /PIN caissier est invalide/
  );
});

test('malformed stored verifier is rejected', async () => {
  await assert.rejects(
    migrateCashierPin({
      id: 'c-5',
      name: 'Mireille',
      pinVerifier: {
        algorithm: 'PLAINTEXT',
        iterations: 1,
        salt: 'bad',
        hash: 'bad'
      },
      role: 'caissier',
      active: true
    }),
    /vérificateur PIN du caissier est invalide/
  );
});
