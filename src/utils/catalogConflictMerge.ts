export interface CatalogMergePreview {
  canMergeAutomatically: boolean;
  merged: Record<string, unknown> | null;
  conflictingFields: string[];
  localChanges: string[];
  remoteChanges: string[];
}

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record).sort().reduce<Record<string, unknown>>((result, key) => {
      result[key] = canonicalize(record[key]);
      return result;
    }, {});
  }
  return value;
};

const equal = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

/**
 * Computes a preview only. It never writes data or changes a queued mutation.
 * A field is merged automatically only when one side still equals the base,
 * or both sides independently reached the same value.
 */
export const previewCatalogThreeWayMerge = (
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>
): CatalogMergePreview => {
  if (!base.id || base.id !== local.id || base.id !== remote.id) {
    throw new Error('Les trois versions ne correspondent pas au même document.');
  }

  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  const merged: Record<string, unknown> = {};
  const conflictingFields: string[] = [];
  const localChanges: string[] = [];
  const remoteChanges: string[] = [];

  for (const key of [...keys].sort()) {
    if (key === 'revision') continue;
    const baseValue = base[key];
    const localValue = local[key];
    const remoteValue = remote[key];
    const localChanged = !equal(baseValue, localValue);
    const remoteChanged = !equal(baseValue, remoteValue);

    if (localChanged) localChanges.push(key);
    if (remoteChanged) remoteChanges.push(key);

    if (!localChanged) {
      if (remoteValue !== undefined) merged[key] = remoteValue;
    } else if (!remoteChanged || equal(localValue, remoteValue)) {
      if (localValue !== undefined) merged[key] = localValue;
    } else {
      conflictingFields.push(key);
    }
  }

  merged.id = base.id;
  if (typeof remote.revision === 'number' && Number.isInteger(remote.revision) && remote.revision >= 0) {
    merged.revision = remote.revision;
  }

  return {
    canMergeAutomatically: conflictingFields.length === 0,
    merged: conflictingFields.length === 0 ? merged : null,
    conflictingFields,
    localChanges,
    remoteChanges
  };
};
