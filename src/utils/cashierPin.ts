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
    return { ...safeCashier, pinVerifier: cashier.pinVerifier };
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
