import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react';
import { useBoutique } from '../../context/BoutiqueContext';
import { syncOutbox, type PendingSyncMutation } from '../../services/syncOutbox';
import { readRemoteCatalogConflict, type RemoteCatalogConflictSnapshot } from '../../services/readRemoteCatalogConflict';
import { previewCatalogThreeWayMerge, type CatalogMergePreview } from '../../utils/catalogConflictMerge';
import { buildCatalogUpdateMutation } from '../../services/catalogSyncMutations';
import { requestSyncNow } from '../../services/syncNetworkMonitor';
import type { Customer, Product, Supplier } from '../../types/boutique';

interface SyncConflictsViewProps {
  storeId: string;
}

export const SyncConflictsView: React.FC<SyncConflictsViewProps> = ({ storeId }) => {
  const { isAdminUnlocked, showToast } = useBoutique();
  const [conflicts, setConflicts] = useState<PendingSyncMutation[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [comparingId, setComparingId] = useState<string | null>(null);
  const [comparison, setComparison] = useState<{ mutationId: string; remote: RemoteCatalogConflictSnapshot } | null>(null);
  const [mergePreview, setMergePreview] = useState<{ mutationId: string; result: CatalogMergePreview } | null>(null);

  const refresh = useCallback(async () => {
    if (!isAdminUnlocked || !storeId) {
      setConflicts([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      setConflicts(await syncOutbox.listBlocked(storeId));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de lire les conflits locaux.');
    } finally {
      setLoading(false);
    }
  }, [isAdminUnlocked, storeId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const compare = async (item: PendingSyncMutation) => {
    setComparingId(item.id);
    setComparison(null);
    setMergePreview(null);
    try {
      const remote = await readRemoteCatalogConflict(item);
      setComparison({ mutationId: item.id, remote });
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : 'Comparaison distante impossible.', 'error');
    } finally {
      setComparingId(null);
    }
  };

  const prepareMergePreview = (item: PendingSyncMutation) => {
    if (comparison?.mutationId !== item.id || !comparison.remote.exists || !comparison.remote.data || !item.basePayload || !item.payload) return;
    try {
      const result = previewCatalogThreeWayMerge(item.basePayload, item.payload, comparison.remote.data);
      setMergePreview({ mutationId: item.id, result });
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : 'Prévisualisation impossible.', 'error');
    }
  };

  const reapplySafeMerge = async (item: PendingSyncMutation) => {
    if (!item.basePayload || !item.payload
      || (item.entity !== 'products' && item.entity !== 'customers' && item.entity !== 'suppliers')
      || item.operation !== 'update') return;

    const confirmed = window.confirm(
      'Réexaminer la version cloud actuelle et réappliquer cette fusion sans chevauchement ? Le cloud sera relu juste avant la mise en file. Aucun envoi ne sera effectué si les données ont changé ou si un chevauchement est détecté.'
    );
    if (!confirmed) return;

    setComparingId(item.id);
    try {
      const currentBlocked = await syncOutbox.listBlocked(storeId);
      const stillBlocked = currentBlocked.find(candidate => candidate.id === item.id);
      if (!stillBlocked || stillBlocked.storeId !== storeId) {
        throw new Error('Ce conflit n’est plus disponible. Actualisez la liste.');
      }

      // Never trust the earlier preview: re-read the cloud immediately before preparing replacement.
      const freshRemote = await readRemoteCatalogConflict(stillBlocked);
      if (!freshRemote.exists || !freshRemote.data || freshRemote.revision === null) {
        throw new Error('Le document distant est absent. La fusion est interrompue.');
      }

      const preview = previewCatalogThreeWayMerge(
        stillBlocked.basePayload,
        stillBlocked.payload,
        freshRemote.data
      );
      if (!preview.canMergeAutomatically || !preview.merged) {
        setComparison({ mutationId: item.id, remote: freshRemote });
        setMergePreview({ mutationId: item.id, result: preview });
        throw new Error('Des champs ont été modifiés des deux côtés. Aucun remplacement n’a été effectué.');
      }

      const nextRevision = freshRemote.revision + 1;
      const mergedRecord = { ...preview.merged, id: item.documentId, revision: nextRevision };
      const remoteBase = { ...freshRemote.data, id: item.documentId, revision: freshRemote.revision };
      const replacement = item.entity === 'products'
        ? buildCatalogUpdateMutation(storeId, 'products', mergedRecord as unknown as Product, freshRemote.revision, remoteBase as unknown as Product)
        : item.entity === 'customers'
          ? buildCatalogUpdateMutation(storeId, 'customers', mergedRecord as unknown as Customer, freshRemote.revision, remoteBase as unknown as Customer)
          : buildCatalogUpdateMutation(storeId, 'suppliers', mergedRecord as unknown as Supplier, freshRemote.revision, remoteBase as unknown as Supplier);

      await syncOutbox.replaceConflict(storeId, item.id, replacement);
      showToast('Fusion réconciliée mise en file. La synchronisation va reprendre.', 'success');
      setComparison(null);
      setMergePreview(null);
      requestSyncNow();
      await refresh();
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : 'Réapplication sécurisée impossible.', 'error');
    } finally {
      setComparingId(null);
    }
  };

  const formatValue = (value: unknown): string => {
    if (value === undefined) return '—';
    if (value === null) return 'null';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  };

  const discard = async (item: PendingSyncMutation) => {
    const confirmed = window.confirm(
      'Abandonner cette modification locale en attente ? Aucune donnée distante ne sera modifiée. Cette action est irréversible.'
    );
    if (!confirmed) return;
    try {
      const removed = await syncOutbox.discardConflict(storeId, item.id);
      if (!removed) {
        showToast('Le conflit n’est plus disponible ou ne correspond pas à cette boutique.', 'warning');
      } else {
        showToast('Modification locale en conflit abandonnée. Les données distantes sont intactes.', 'info');
      }
      await refresh();
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : 'Impossible de clôturer ce conflit.', 'error');
    }
  };

  if (!isAdminUnlocked) {
    return <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
      <div className="flex items-center gap-2 text-amber-900"><AlertTriangle className="h-5 w-5" /><h2 className="font-bold">Accès administrateur requis</h2></div>
      <p className="mt-2 text-sm text-amber-800">Déverrouillez l’espace administrateur pour consulter les conflits de synchronisation de cette boutique.</p>
    </section>;
  }

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-xl font-black text-slate-900">Conflits de synchronisation</h2>
        <p className="mt-1 text-sm text-slate-500">Modifications locales bloquées pour protéger les versions déjà enregistrées sur le cloud.</p>
      </div>
      <button type="button" onClick={() => void refresh()} disabled={loading}
        className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Actualiser
      </button>
    </div>

    {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
    {loading && <p className="text-sm text-slate-500">Lecture de la file locale…</p>}
    {!loading && !error && conflicts.length === 0 && <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6">
      <p className="font-bold text-emerald-900">Aucun conflit en attente</p>
      <p className="mt-1 text-sm text-emerald-800">Toutes les modifications actuellement bloquées ont été traitées ou aucune n’a été détectée sur cet appareil.</p>
    </div>}

    {conflicts.map(item => <article key={item.id} className="rounded-2xl border border-amber-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-amber-700"><AlertTriangle className="h-4 w-4 shrink-0" /><span className="text-xs font-extrabold uppercase tracking-wide">Conflit bloquant</span></div>
          <h3 className="mt-2 font-bold text-slate-900">{item.entity} · {item.operation}</h3>
          <p className="mt-1 break-all text-xs text-slate-500">Document : {item.documentId}</p>
          {item.expectedRevision !== undefined && <p className="mt-1 text-xs text-slate-500">Révision locale attendue : {item.expectedRevision}</p>}
          <p className="mt-2 text-xs text-slate-500">Détecté le {new Date(item.createdAt).toLocaleString('fr-FR')} · {item.attempts} tentative(s)</p>
        </div>
        <div className="flex flex-wrap gap-2">
        {(item.entity === 'products' || item.entity === 'customers' || item.entity === 'suppliers') && item.operation === 'update' && <button type="button" onClick={() => void compare(item)} disabled={comparingId !== null}
          className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-sky-200 px-3 py-2 text-xs font-bold text-sky-700 hover:bg-sky-50 disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${comparingId === item.id ? 'animate-spin' : ''}`} /> {comparingId === item.id ? 'Comparaison…' : 'Comparer avec le cloud'}
        </button>}
        <button type="button" onClick={() => void discard(item)}
          className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-50">
          <Trash2 className="h-4 w-4" /> Abandonner cette modification
        </button>
        </div>
      </div>
      {comparison?.mutationId === item.id && <div className="mt-4 rounded-xl border border-sky-200 bg-sky-50/60 p-3">
        <h4 className="text-sm font-extrabold text-sky-950">Comparaison en lecture seule</h4>
        {!comparison.remote.exists ? <p className="mt-2 text-xs text-sky-900">Le document n’existe plus dans le cloud.</p> : <>
          <p className="mt-1 text-xs text-sky-900">Révision distante : {comparison.remote.revision}</p>
          <div className="mt-3 overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-xs">
            <thead><tr className="border-b border-sky-200 text-sky-900"><th className="p-2">Champ</th><th className="p-2">Valeur locale en attente</th><th className="p-2">Valeur distante actuelle</th></tr></thead>
            <tbody>{Array.from(new Set([...Object.keys(item.payload ?? {}), ...Object.keys(comparison.remote.data ?? {})])).sort().map(key => {
              const localValue = formatValue(item.payload?.[key]);
              const remoteValue = formatValue(comparison.remote.data?.[key]);
              const differs = localValue !== remoteValue;
              return <tr key={key} className={differs ? 'border-b border-sky-100 bg-amber-50' : 'border-b border-sky-100'}><th className="p-2 font-semibold text-slate-700">{key}</th><td className="max-w-xs break-all p-2 text-slate-700">{localValue}</td><td className="max-w-xs break-all p-2 text-slate-700">{remoteValue}</td></tr>;
            })}</tbody>
          </table></div>
          <p className="mt-2 text-[11px] leading-5 text-sky-900">Les différences sont surlignées. Cette comparaison ne fusionne, ne réapplique et ne modifie aucune donnée.</p>
          {item.basePayload && <button type="button" onClick={() => prepareMergePreview(item)}
            className="mt-3 inline-flex min-h-10 items-center rounded-lg border border-sky-300 bg-white px-3 py-2 text-xs font-bold text-sky-800 hover:bg-sky-100">
            Prévisualiser une fusion à trois versions
          </button>}
          {item.basePayload && mergePreview?.mutationId === item.id && mergePreview.result.canMergeAutomatically && <button type="button"
            onClick={() => void reapplySafeMerge(item)} disabled={comparingId !== null}
            className="mt-3 ml-2 inline-flex min-h-10 items-center rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50">
            {comparingId === item.id ? 'Vérification…' : 'Réexaminer et réappliquer la fusion'}
          </button>}
        </>}
      </div>}
      {mergePreview?.mutationId === item.id && <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
        <h4 className="text-sm font-extrabold text-slate-900">Aperçu de fusion — aucune écriture effectuée</h4>
        {mergePreview.result.canMergeAutomatically ? <>
          <p className="mt-1 text-xs font-semibold text-emerald-800">Fusion sans conflit de champs détectée.</p>
          <p className="mt-1 text-xs text-slate-600">Champs modifiés localement : {mergePreview.result.localChanges.join(', ') || 'aucun'}.</p>
          <p className="mt-1 text-xs text-slate-600">Champs modifiés à distance : {mergePreview.result.remoteChanges.join(', ') || 'aucun'}.</p>
          <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-slate-900 p-3 text-[11px] text-slate-100">{JSON.stringify(mergePreview.result.merged, null, 2)}</pre>
        </> : <>
          <p className="mt-1 text-xs font-semibold text-amber-800">Fusion automatique refusée : modification concurrente des mêmes champs.</p>
          <p className="mt-1 text-xs text-slate-700">Champs à arbitrer manuellement : {mergePreview.result.conflictingFields.join(', ')}.</p>
        </>}
        <p className="mt-2 text-[11px] leading-5 text-slate-500">Cet aperçu est informatif. La mutation reste bloquée et aucun changement n’est envoyé au cloud.</p>
      </div>}
      {item.lastError && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-5 text-amber-900">{item.lastError}</p>}
      <p className="mt-3 text-[11px] leading-5 text-slate-500">Aucune réapplication automatique n’est proposée : comparez les données dans la boutique avant de saisir à nouveau une modification. L’abandon ne supprime que cette intention locale.</p>
    </article>)}
  </section>;
};
