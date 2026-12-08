import type { AdminPinVerifier } from './adminPinCrypto';
import { createAdminPinVerifier, verifyAdminPin } from './adminPinCrypto';

export interface CashierPinRecord {
  pin?: string;
  pinVerifier?: AdminPinVerifier;
}

/**
 * Migrates a legacy cashier record to a salted verifier and removes the
 * plaintext PIN. Records without a PIN remain unconfigured.
 */
export const migrateCashierPin = async <T extends CashierPinRecord>(
  cashier: T
): Promise<Omit<T, 'pin'> & { pinVerifier?: AdminPinVerifier }> => {
  const { pin, ...safeCashier } = cashier;

  if (cashier.pinVerifier) {
    const verifier = cashier.pinVerifier;
    if (
      verifier.algorithm !== 'PBKDF2-SHA-256'
      || !Number.isInteger(verifier.iterations)
      || verifier.iterations < 100_000
      || verifier.iterations > 1_000_000
      || !/^[0-9a-f]{32}$/i.test(verifier.salt)
      || !/^[0-9a-f]{64}$/i.test(verifier.hash)
    ) {
      throw new Error('Le vérificateur PIN du caissier est invalide.');
    }
    return { ...safeCashier, pinVerifier: verifier };
  }

  if (!pin) {
    return safeCashier;
  }

  if (!/^\d{4}$/.test(pin)) {
    throw new Error('Un ancien PIN caissier est invalide. Corrigez-le avant la migration.');
  }

  const pinVerifier = await createAdminPinVerifier(pin);
  return { ...safeCashier, pinVerifier };
};

export const verifyCashierPin = async (
  pin: string,
  cashier: CashierPinRecord
): Promise<boolean> => {
  if (!cashier.pinVerifier) return false;
  return verifyAdminPin(pin, cashier.pinVerifier);
};
