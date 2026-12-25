import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, MailPlus, RefreshCw, ShieldCheck, UserRound, UserRoundX, Users } from 'lucide-react';
import {
  changeEmployeeRole,
  createEmployeeInvitation,
  listEmployeeInvitations,
  listEmployees,
  reactivateEmployee,
  revokeEmployeeInvitation,
  suspendEmployee,
  type EmployeeInvitation,
  type EmployeeMembership,
  type EmployeeRole
} from '../../services/employeeService';

interface TeamManagementViewProps {
  storeId: string;
}

const dateLabel = (value: unknown): string => {
  if (!value) return 'Date inconnue';
  const date = value instanceof Date
    ? value
    : typeof value === 'object' && value !== null && 'toDate' in value && typeof value.toDate === 'function'
      ? value.toDate()
      : null;
  return date instanceof Date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }).format(date)
    : 'Date inconnue';
};

const roleLabel = (role: EmployeeRole) => role === 'manager' ? 'Gestionnaire' : 'Caissier';

export const TeamManagementView: React.FC<TeamManagementViewProps> = ({ storeId }) => {
  const [employees, setEmployees] = useState<EmployeeMembership[]>([]);
  const [invitations, setInvitations] = useState<EmployeeInvitation[]>([]);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<EmployeeRole>('cashier');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [createdLink, setCreatedLink] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextEmployees, nextInvitations] = await Promise.all([
        listEmployees(storeId),
        listEmployeeInvitations(storeId)
      ]);
      setEmployees(nextEmployees);
      setInvitations(nextInvitations);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de charger les données de l’équipe.');
    } finally {
      setLoading(false);
    }
  }, [storeId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const pendingCount = useMemo(
    () => invitations.filter(item => item.status === 'pending' && dateIsFuture(item.expiresAt)).length,
    [invitations]
  );

  function dateIsFuture(value: unknown): boolean {
    const date = value instanceof Date
      ? value
      : typeof value === 'object' && value !== null && 'toDate' in value && typeof value.toDate === 'function'
        ? value.toDate()
        : null;
    return date instanceof Date && date.getTime() > Date.now();
  }

  const makeInvitationLink = (invitationId: string) => {
    const base = new URL(import.meta.env.BASE_URL, window.location.origin);
    base.searchParams.set('inviteStore', storeId);
    base.searchParams.set('inviteId', invitationId);
    return base.toString();
  };

  const submitInvitation = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError('');
    setNotice('');
    setCreatedLink('');
    try {
      const invitationId = await createEmployeeInvitation(storeId, { email, displayName: name, role });
      const link = makeInvitationLink(invitationId);
      setCreatedLink(link);
      setNotice('Invitation créée. Partagez ce lien avec la personne invitée.');
      setName('');
      setEmail('');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'La création de l’invitation a échoué.');
    } finally {
      setCreating(false);
    }
  };

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setNotice('Lien copié. Vous pouvez le partager par WhatsApp ou e-mail.');
      setError('');
    } catch {
      setError('Copie automatique impossible sur cet appareil. Sélectionnez et copiez le lien manuellement.');
    }
  };

  const runEmployeeAction = async (uid: string, action: () => Promise<void>, confirmation: string) => {
    if (!window.confirm(confirmation)) return;
    setBusyId(uid);
    setError('');
    setNotice('');
    try {
      await action();
      setNotice('Modification enregistrée.');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'La modification a échoué.');
    } finally {
      setBusyId('');
    }
  };

  const runInvitationAction = async (id: string) => {
    if (!window.confirm('Révoquer cette invitation ? Le lien ne permettra plus de rejoindre la boutique.')) return;
    setBusyId(id);
    setError('');
    setNotice('');
    try {
      await revokeEmployeeInvitation(storeId, id);
      setNotice('Invitation révoquée.');
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'La révocation a échoué.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900"><MailPlus className="h-4 w-4 text-emerald-700" /> Inviter un membre</h4>
            <p className="mt-1 text-xs leading-5 text-slate-500">L’invitation est valable 7 jours. La personne devra utiliser cette adresse e-mail et la vérifier avant tout accès.</p>
          </div>
          <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800">{pendingCount} en attente</span>
        </div>
        <form onSubmit={submitInvitation} className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-700">Nom complet
            <input required maxLength={120} value={name} onChange={event => setName(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-600" placeholder="Nom de l’employé" />
          </label>
          <label className="text-xs font-semibold text-slate-700">Adresse e-mail
            <input required type="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-600" placeholder="employe@exemple.com" />
          </label>
          <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Rôle attribué
            <select value={role} onChange={event => setRole(event.target.value as EmployeeRole)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-600">
              <option value="cashier">Caissier — opérations de caisse</option>
              <option value="manager">Gestionnaire — opérations autorisées de gestion</option>
            </select>
          </label>
          <button type="submit" disabled={creating || !name.trim() || !email.trim()} className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-bold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-2">
            <MailPlus className="h-4 w-4" /> {creating ? 'Création…' : 'Créer l’invitation'}
          </button>
        </form>
        {createdLink && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
            <p className="text-xs font-bold text-emerald-950">Lien d’invitation prêt à partager</p>
            <p className="mt-1 break-all text-[11px] text-emerald-900">{createdLink}</p>
            <button type="button" onClick={() => void copyLink(createdLink)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-emerald-800 px-3 py-2 text-xs font-bold text-white"><Copy className="h-3.5 w-3.5" /> Copier le lien</button>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h4 className="flex items-center gap-2 text-sm font-bold text-slate-900"><Users className="h-4 w-4 text-slate-700" /> Membres de l’équipe</h4>
            <p className="mt-1 text-xs text-slate-500">Les droits sont appliqués par les règles de sécurité, pas seulement par l’interface.</p>
          </div>
          <button type="button" onClick={() => void refresh()} disabled={loading} aria-label="Actualiser l’équipe" className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
        </div>
        {loading ? <p className="py-6 text-center text-xs text-slate-500">Chargement de l’équipe…</p> : employees.length === 0 ? <p className="py-6 text-center text-xs text-slate-500">Aucun employé actif ou suspendu pour le moment.</p> : (
          <div className="mt-3 divide-y divide-slate-100">
            {employees.map(employee => (
              <article key={employee.uid} className="py-3 first:pt-1 last:pb-1">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-sm font-semibold text-slate-900"><UserRound className="h-4 w-4 shrink-0 text-slate-400" /> <span className="truncate">{employee.displayName || employee.email}</span></p>
                    <p className="mt-0.5 break-all text-xs text-slate-500">{employee.email}</p>
                    <p className="mt-1 text-[10px] text-slate-500">{roleLabel(employee.role)} · {employee.active ? 'Actif' : 'Suspendu'}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select aria-label={`Rôle de ${employee.displayName || employee.email}`} value={employee.role} disabled={busyId === employee.uid || !employee.active} onChange={event => void runEmployeeAction(employee.uid, () => changeEmployeeRole(storeId, employee.uid, event.target.value as EmployeeRole), 'Modifier le rôle de cet employé ?')} className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs disabled:opacity-50">
                      <option value="cashier">Caissier</option><option value="manager">Gestionnaire</option>
                    </select>
                    {employee.active ? (
                      <button type="button" disabled={busyId === employee.uid} onClick={() => void runEmployeeAction(employee.uid, () => suspendEmployee(storeId, employee.uid), 'Suspendre cet employé ? Il perdra immédiatement son accès aux données de la boutique.')} className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"><UserRoundX className="h-3.5 w-3.5" /> Suspendre</button>
                    ) : (
                      <button type="button" disabled={busyId === employee.uid} onClick={() => void runEmployeeAction(employee.uid, () => reactivateEmployee(storeId, employee.uid), 'Réactiver cet employé ?')} className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 px-2.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-50"><ShieldCheck className="h-3.5 w-3.5" /> Réactiver</button>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h4 className="text-sm font-bold text-slate-900">Historique des invitations</h4>
        {loading ? <p className="py-5 text-center text-xs text-slate-500">Chargement…</p> : invitations.length === 0 ? <p className="py-5 text-center text-xs text-slate-500">Aucune invitation créée.</p> : (
          <div className="mt-3 space-y-2">
            {invitations.map(invitation => {
              const expired = invitation.status === 'pending' && !dateIsFuture(invitation.expiresAt);
              const status = expired ? 'Expirée' : invitation.status === 'accepted' ? 'Acceptée' : invitation.status === 'revoked' ? 'Révoquée' : 'En attente';
              return (
                <div key={invitation.id} className="flex flex-col gap-2 rounded-lg border border-slate-100 bg-slate-50 p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-slate-900">{invitation.displayName} · {roleLabel(invitation.role)}</p>
                    <p className="break-all text-[11px] text-slate-600">{invitation.email}</p>
                    <p className="mt-1 text-[10px] text-slate-500">Créée le {dateLabel(invitation.createdAt)} · Expire le {dateLabel(invitation.expiresAt)}</p>
                    <p className="mt-1 text-[10px] font-bold text-slate-700">{status}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    {invitation.status === 'pending' && !expired && <button type="button" onClick={() => void copyLink(makeInvitationLink(invitation.id))} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[11px] font-semibold text-slate-700"><Copy className="h-3 w-3" /> Copier</button>}
                    {invitation.status === 'pending' && !expired && <button type="button" disabled={busyId === invitation.id} onClick={() => void runInvitationAction(invitation.id)} className="rounded-lg border border-rose-200 bg-white px-2.5 py-2 text-[11px] font-semibold text-rose-700 disabled:opacity-50">Révoquer</button>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900"><Check className="h-4 w-4 shrink-0" />{notice}</p>}
      <p className="text-[10px] leading-5 text-slate-500">La création et la gestion des invitations nécessitent une connexion Internet. L’acceptation distante reste verrouillée pendant la validation de sécurité.</p>
    </div>
  );
};
