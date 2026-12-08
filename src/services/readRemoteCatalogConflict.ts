import { doc, getDoc, getFirestore } from 'firebase/firestore';
import { auth } from './firebase';
import type { PendingSyncMutation } from './syncOutbox';

export interface RemoteCatalogConflictSnapshot {
  exists: boolean;
  data: Record<string, unknown> | null;
  revision: number | null;
}

/**
 * Read-only inspection of a blocked product/customer/supplier update.
 * Revalidates the current verified Firebase identity and active store membership.
 * This function never writes, retries, or changes the outbox.
 */
export const readRemoteCatalogConflict = async (
  mutation: PendingSyncMutation
): Promise<RemoteCatalogConflictSnapshot> => {
  if (mutation.operation !== 'update'
    || (mutation.entity !== 'products' && mutation.entity !== 'customers' && mutation.entity !== 'suppliers')
    || !mutation.storeId.trim()
    || mutation.storeId.includes('/')
    || !mutation.documentId.trim()
    || mutation.documentId.includes('/')) {
    throw new Error('Ce type de conflit ne peut pas être comparé à distance.');
  }

  const user = auth.currentUser;
  if (!user || !user.uid || !user.emailVerified) {
    throw new Error('Une session Google vérifiée est nécessaire pour consulter la version distante.');
  }
  const token = await user.getIdTokenResult();
  if (token.claims.email_verified !== true) {
    throw new Error('Le jeton de connexion ne confirme pas une adresse e-mail vérifiée.');
  }

  const database = getFirestore(auth.app);
  const membershipRef = doc(database, 'stores', mutation.storeId, 'members', user.uid);
  const membership = await getDoc(membershipRef);
  if (!membership.exists()) throw new Error('Aucune adhésion à cette boutique.');
  const member = membership.data();
  if (member.uid !== user.uid || member.active !== true
    || !['owner', 'manager', 'cashier'].includes(String(member.role))) {
    throw new Error('L’adhésion à cette boutique est inactive ou invalide.');
  }

  if (auth.currentUser?.uid !== user.uid) {
    throw new Error('La session a changé pendant la vérification. Recommencez.');
  }

  const target = doc(database, 'stores', mutation.storeId, mutation.entity, mutation.documentId);
  const snapshot = await getDoc(target);
  if (!snapshot.exists()) return { exists: false, data: null, revision: null };

  const data = snapshot.data();
  const revision = data.revision === undefined ? 0 : data.revision;
  if (!Number.isInteger(revision) || revision < 0) {
    throw new Error('La révision distante est invalide : comparaison interrompue.');
  }
  return { exists: true, data, revision };
};
