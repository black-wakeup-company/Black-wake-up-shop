export interface StocktakeHistoryLine {
  productId: string;
  productName: string;
  quantityBefore: number;
  quantityCounted: number;
  quantityDelta: number;
}
export interface StocktakeHistoryOperation {
  id: string;
  reason: string;
  lines: StocktakeHistoryLine[];
  changedProductCount: number;
  countedProductCount: number;
  createdAt: string;
  createdBy: string;
}
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>).sort()
    .reduce<Record<string, unknown>>((out, key) => { out[key] = canonical((value as Record<string, unknown>)[key]); return out; }, {})
  : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const validateOperation = (raw: unknown): StocktakeHistoryOperation => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Événement d’inventaire invalide.');
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.includes('/')
    || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 240
    || typeof value.createdBy !== 'string' || !value.createdBy.trim()
    || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))
    || !Array.isArray(value.lines) || value.lines.length === 0 || value.lines.length > 150
    || !Number.isSafeInteger(value.changedProductCount) || Number(value.changedProductCount) < 0
    || !Number.isSafeInteger(value.countedProductCount) || value.countedProductCount !== value.lines.length) {
    throw new Error('Événement d’inventaire distant incohérent.');
  }
  const seen = new Set<string>();
  let changed = 0;
  const lines = value.lines.map((rawLine): StocktakeHistoryLine => {
    if (!rawLine || typeof rawLine !== 'object' || Array.isArray(rawLine)) throw new Error('Ligne d’inventaire invalide.');
    const line = rawLine as Record<string, unknown>;
    if (typeof line.productId !== 'string' || !line.productId.trim() || line.productId.includes('/')
      || seen.has(line.productId) || typeof line.productName !== 'string'
      || !Number.isSafeInteger(line.quantityBefore) || Number(line.quantityBefore) < 0
      || !Number.isSafeInteger(line.quantityCounted) || Number(line.quantityCounted) < 0
      || !Number.isSafeInteger(line.quantityDelta)
      || Number(line.quantityDelta) !== Number(line.quantityCounted) - Number(line.quantityBefore)) {
      throw new Error('Ligne d’inventaire distante incohérente.');
    }
    seen.add(line.productId);
    if (line.quantityDelta !== 0) changed++;
    return {
      productId: line.productId, productName: line.productName,
      quantityBefore: Number(line.quantityBefore), quantityCounted: Number(line.quantityCounted),
      quantityDelta: Number(line.quantityDelta)
    };
  });
  if (changed !== value.changedProductCount) throw new Error('Le nombre d’écarts de l’inventaire est incohérent.');
  return {
    id: value.id, reason: value.reason, lines,
    changedProductCount: Number(value.changedProductCount),
    countedProductCount: Number(value.countedProductCount),
    createdAt: value.createdAt, createdBy: value.createdBy
  };
};

export const mergeStocktakeOperations = (
  local: StocktakeHistoryOperation[],
  remote: unknown[]
): StocktakeHistoryOperation[] => {
  const merged = new Map<string, StocktakeHistoryOperation>();
  for (const raw of local) {
    const operation = validateOperation(raw);
    const existing = merged.get(operation.id);
    if (existing && !same(existing, operation)) throw new Error('Conflit sur un inventaire local déjà enregistré.');
    merged.set(operation.id, operation);
  }
  for (const raw of remote) {
    const operation = validateOperation(raw);
    const existing = merged.get(operation.id);
    if (existing && !same(existing, operation)) throw new Error('Conflit sur une référence d’inventaire déjà utilisée.');
    merged.set(operation.id, operation);
  }
  return [...merged.values()].sort((a, b) =>
    Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id)
  );
};
