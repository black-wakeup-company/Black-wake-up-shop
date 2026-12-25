import type { CashSession, Expense } from '../types/boutique';

export const mergeExpenseSnapshots = (
  local: Expense[],
  remote: Expense[],
  pendingDeletionIds: string[] = []
): Expense[] => {
  const deleted = new Set(pendingDeletionIds);
  const byId = new Map<string, Expense>();
  for (const expense of [...remote, ...local]) {
    if (deleted.has(expense.id)) continue;
    const previous = byId.get(expense.id);
    if (!previous || (expense.revision ?? 0) >= (previous.revision ?? 0)) {
      byId.set(expense.id, expense);
    }
  }
  return [...byId.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
};

export const chooseCashSessionSnapshot = (
  local: CashSession | null,
  remote: CashSession[]
): CashSession | null => {
  if (!remote.length) return local;
  const latestRemote = [...remote].sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt))[0];
  if (!local) return latestRemote;
  const localIsNewer = Date.parse(local.openedAt) > Date.parse(latestRemote.openedAt)
    || (local.id === latestRemote.id && (local.revision ?? 0) > (latestRemote.revision ?? 0));
  return localIsNewer ? local : latestRemote;
};
