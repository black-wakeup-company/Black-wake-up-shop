import React, { useMemo, useState } from 'react';
import { useBoutique } from '../../context/BoutiqueContext';
import { Supplier } from '../../types/boutique';
import { Building2, Search, Plus, Pencil, Archive, X, Phone, Mail, MapPin, Users, Truck } from 'lucide-react';

export const SuppliersView: React.FC = () => {
  const { suppliers, purchaseOrders, addSupplier, updateSupplier, archiveSupplier, showToast } = useBoutique();
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [address, setAddress] = useState('');
  const [taxId, setTaxId] = useState('');
  const [notes, setNotes] = useState('');

  const filtered = useMemo(() => suppliers.filter((supplier) => {
    if (supplier.active === showArchived) return false;
    const term = search.trim().toLocaleLowerCase();
    return !term || [supplier.name, supplier.phone, supplier.email, supplier.contactPerson]
      .some((value) => value?.toLocaleLowerCase().includes(term));
  }), [suppliers, search, showArchived]);

  const activeCount = suppliers.filter((supplier) => supplier.active).length;
  const openForm = (supplier?: Supplier) => {
    setEditing(supplier || null);
    setName(supplier?.name || '');
    setPhone(supplier?.phone || '');
    setEmail(supplier?.email || '');
    setContactPerson(supplier?.contactPerson || '');
    setAddress(supplier?.address || '');
    setTaxId(supplier?.taxOrBusinessId || '');
    setNotes(supplier?.notes || '');
    setModalOpen(true);
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      showToast('Le nom du fournisseur est obligatoire.', 'warning');
      return;
    }
    const data = {
      name: name.trim(), phone: phone.trim(), email: email.trim() || undefined,
      contactPerson: contactPerson.trim() || undefined, address: address.trim() || undefined,
      taxOrBusinessId: taxId.trim() || undefined, notes: notes.trim() || undefined,
      active: editing?.active ?? true
    };
    if (editing) updateSupplier(editing.id, data);
    else if (!addSupplier(data)) return;
    setModalOpen(false);
  };

  const orderCount = (supplierId: string) => purchaseOrders.filter((order) => order.supplierId === supplierId).length;

  return (
    <div className="bp-view mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      <section className="relative overflow-hidden rounded-3xl bg-slate-950 px-6 py-7 text-white shadow-xl sm:px-8">
        <div className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-emerald-500/20 blur-3xl" />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-400/10 px-3 py-1 text-[10px] font-bold uppercase tracking-[0.18em] text-emerald-300">
              <Building2 className="h-3.5 w-3.5" /> Réseau fournisseurs
            </div>
            <h2 className="text-2xl font-black tracking-tight sm:text-3xl">Gestion des fournisseurs</h2>
            <p className="mt-2 max-w-xl text-sm text-slate-300">Centralisez les coordonnées de vos partenaires et préparez le suivi des approvisionnements.</p>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <Users className="h-4 w-4 text-emerald-300" /> {activeCount} fournisseur{activeCount > 1 ? 's' : ''} actif{activeCount > 1 ? 's' : ''}
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row">
          <div className="relative w-full sm:max-w-md">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher nom, téléphone, contact..." className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" />
          </div>
          <button type="button" onClick={() => setShowArchived((value) => !value)} className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50">
            {showArchived ? 'Voir les fournisseurs actifs' : 'Voir les fournisseurs archivés'}
          </button>
        </div>
        {!showArchived && <button type="button" onClick={() => openForm()} className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"><Plus className="h-4 w-4" /> Nouveau fournisseur</button>}
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              <tr><th className="px-5 py-3">Fournisseur</th><th className="px-5 py-3">Coordonnées</th><th className="px-5 py-3">Commandes</th><th className="px-5 py-3 text-right">Actions</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((supplier) => (
                <tr key={supplier.id} className="transition-colors hover:bg-slate-50/70">
                  <td className="px-5 py-4">
                    <div className="font-bold text-slate-900">{supplier.name}</div>
                    {supplier.contactPerson && <div className="mt-1 text-[11px] text-slate-500">Contact : {supplier.contactPerson}</div>}
                    {supplier.taxOrBusinessId && <div className="mt-1 text-[10px] text-slate-400">ID : {supplier.taxOrBusinessId}</div>}
                  </td>
                  <td className="px-5 py-4 text-slate-600">
                    <div className="flex items-center gap-2"><Phone className="h-3.5 w-3.5 text-slate-400" />{supplier.phone || 'Non renseigné'}</div>
                    {supplier.email && <div className="mt-1 flex items-center gap-2"><Mail className="h-3.5 w-3.5 text-slate-400" />{supplier.email}</div>}
                    {supplier.address && <div className="mt-1 flex items-center gap-2"><MapPin className="h-3.5 w-3.5 text-slate-400" />{supplier.address}</div>}
                  </td>
                  <td className="px-5 py-4"><span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700"><Truck className="h-3.5 w-3.5" />{orderCount(supplier.id)}</span></td>
                  <td className="px-5 py-4 text-right">
                    <div className="inline-flex items-center gap-1">
                      {!showArchived && <button type="button" onClick={() => openForm(supplier)} title="Modifier" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"><Pencil className="h-4 w-4" /></button>}
                      {!showArchived && <button type="button" onClick={() => archiveSupplier(supplier.id)} title="Archiver" className="rounded-lg p-2 text-amber-600 hover:bg-amber-50"><Archive className="h-4 w-4" /></button>}
                      {showArchived && <button type="button" onClick={() => updateSupplier(supplier.id, { active: true })} className="rounded-lg px-3 py-2 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50">Réactiver</button>}
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && <tr><td colSpan={4} className="px-5 py-14 text-center"><Building2 className="mx-auto mb-3 h-8 w-8 text-slate-300" /><p className="font-semibold text-slate-700">Aucun fournisseur trouvé</p><p className="mt-1 text-xs text-slate-400">{showArchived ? 'Aucun fournisseur archivé.' : 'Ajoutez votre premier fournisseur pour commencer.'}</p></td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="my-auto w-full max-w-xl rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl sm:p-6">
          <div className="mb-5 flex items-center justify-between border-b border-slate-100 pb-3">
            <div><h3 className="font-bold text-slate-900">{editing ? 'Modifier le fournisseur' : 'Nouveau fournisseur'}</h3><p className="mt-1 text-xs text-slate-500">Les champs marqués d’un astérisque sont obligatoires.</p></div>
            <button type="button" onClick={() => setModalOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
          </div>
          <form onSubmit={save} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Nom du fournisseur *<input required autoFocus value={name} onChange={(event) => setName(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" placeholder="Nom de l’entreprise ou du fournisseur" /></label>
              <label className="text-xs font-semibold text-slate-700">Téléphone<input value={phone} onChange={(event) => setPhone(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" placeholder="+243..." /></label>
              <label className="text-xs font-semibold text-slate-700">E-mail<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" placeholder="contact@entreprise.com" /></label>
              <label className="text-xs font-semibold text-slate-700">Personne de contact<input value={contactPerson} onChange={(event) => setContactPerson(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" /></label>
              <label className="text-xs font-semibold text-slate-700">N° fiscal / identifiant<input value={taxId} onChange={(event) => setTaxId(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" /></label>
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Adresse<input value={address} onChange={(event) => setAddress(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" /></label>
              <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Notes<textarea rows={3} value={notes} onChange={(event) => setNotes(event.target.value)} className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm font-normal outline-none focus:border-emerald-500" /></label>
            </div>
            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setModalOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-50">Annuler</button>
              <button type="submit" className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-700">{editing ? 'Enregistrer les modifications' : 'Créer le fournisseur'}</button>
            </div>
          </form>
        </div>
      </div>}
    </div>
  );
};
