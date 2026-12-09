import React, { useMemo, useState } from 'react';
import { useBoutique } from '../../context/BoutiqueContext';
import { Supplier } from '../../types/boutique';
import { Building2, Search, Plus, Pencil, Archive, X, Phone, Mail, MapPin, Users, Truck } from 'lucide-react';

export const SuppliersView: React.FC = () => {
  const { suppliers, purchaseOrders, products, addSupplier, updateSupplier, archiveSupplier, receivePurchaseOrder, createPurchaseOrder, recordSupplierPayment, recordSupplierRefund, supplierLedgerEntries, supplierPayments, supplierRefunds, exchangeRateUSD, showToast } = useBoutique();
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
  const [receivingOrderId, setReceivingOrderId] = useState<string | null>(null);
  const [receivedQuantities, setReceivedQuantities] = useState<Record<string, number>>({});
  const [receiptNotes, setReceiptNotes] = useState('');
  const [isReceiving, setIsReceiving] = useState(false);
  const [paymentSupplierId, setPaymentSupplierId] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentCurrency, setPaymentCurrency] = useState<'FC' | 'USD'>('FC');
  const [paymentMethod, setPaymentMethod] = useState<'especes' | 'carte' | 'mobile_money' | 'virement'>('especes');
  const [paymentAllocations, setPaymentAllocations] = useState<Record<string, string>>({});
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');
  const [refundSupplierId, setRefundSupplierId] = useState<string | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundCurrency, setRefundCurrency] = useState<'FC' | 'USD'>('FC');
  const [refundMethod, setRefundMethod] = useState<'especes' | 'carte' | 'mobile_money' | 'virement'>('especes');
  const [refundAllocations, setRefundAllocations] = useState<Record<string, string>>({});
  const [refundReference, setRefundReference] = useState('');
  const [refundReason, setRefundReason] = useState('Retour de marchandises');
  const [refundNotes, setRefundNotes] = useState('');
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [orderSupplierId, setOrderSupplierId] = useState('');
  const [orderCurrency, setOrderCurrency] = useState<'FC' | 'USD'>('FC');
  const [orderRate, setOrderRate] = useState(String(exchangeRateUSD));
  const [orderExpectedDate, setOrderExpectedDate] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [orderLines, setOrderLines] = useState([{ productId: '', quantity: '1', unitCost: '0' }]);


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
  const paymentSupplier = suppliers.find(item => item.id === paymentSupplierId) || null;
  const supplierOrders = paymentSupplier ? purchaseOrders.filter(order => order.supplierId === paymentSupplier.id) : [];
  const outstandingForOrder = (orderId: string) => Math.max(0, supplierLedgerEntries
    .filter(entry => entry.supplierId === paymentSupplierId && entry.purchaseOrderId === orderId)
    .reduce((sum, entry) => sum + entry.balanceDeltaFC, 0));
  const openPaymentForm = (supplierId: string) => {
    setPaymentSupplierId(supplierId);
    setPaymentAmount('');
    setPaymentCurrency('FC');
    setPaymentMethod('especes');
    setPaymentAllocations({});
    setPaymentReference('');
    setPaymentNotes('');
  };
  const submitSupplierPayment = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!paymentSupplierId) return;
    const payment = await recordSupplierPayment({
      supplierId: paymentSupplierId,
      amount: Number(paymentAmount),
      currency: paymentCurrency,
      paymentMethod,
      allocations: Object.entries(paymentAllocations)
        .filter(([, value]) => Number(value) > 0)
        .map(([purchaseOrderId, value]) => ({ purchaseOrderId, amount: Number(value) })),
      reference: paymentReference,
      notes: paymentNotes
    });
    if (payment) setPaymentSupplierId(null);
  };

  const refundSupplier = suppliers.find(item => item.id === refundSupplierId) || null;
  const refundOrders = refundSupplier ? purchaseOrders.filter(order => order.supplierId === refundSupplier.id) : [];
  const outstandingForRefund = (orderId: string) => Math.max(0, supplierLedgerEntries.filter(entry => entry.supplierId === refundSupplierId && entry.purchaseOrderId === orderId).reduce((sum, entry) => sum + entry.balanceDeltaFC, 0));
  const openRefundForm = (supplierId: string) => { setRefundSupplierId(supplierId); setRefundAmount(''); setRefundCurrency('FC'); setRefundMethod('especes'); setRefundAllocations({}); setRefundReference(''); setRefundReason('Retour de marchandises'); setRefundNotes(''); };
  const submitSupplierRefund = async (event: React.FormEvent) => {
    event.preventDefault(); if (!refundSupplierId) return;
    const refund = await recordSupplierRefund({ supplierId: refundSupplierId, amount: Number(refundAmount), currency: refundCurrency, paymentMethod: refundMethod, allocations: Object.entries(refundAllocations).filter(([, value]) => Number(value) > 0).map(([purchaseOrderId, value]) => ({ purchaseOrderId, amount: Number(value) })), reference: refundReference, reason: refundReason, notes: refundNotes });
    if (refund) setRefundSupplierId(null);
  };
  const openOrderForm = () => {
    setOrderSupplierId(suppliers.find(item => item.active)?.id || '');
    setOrderCurrency('FC');
    setOrderRate(String(exchangeRateUSD));
    setOrderExpectedDate('');
    setOrderNotes('');
    setOrderLines([{ productId: '', quantity: '1', unitCost: '0' }]);
    setOrderModalOpen(true);
  };
  const submitOrder = (event: React.FormEvent) => {
    event.preventDefault();
    const order = createPurchaseOrder({
      supplierId: orderSupplierId,
      currency: orderCurrency,
      exchangeRateUsed: Number(orderRate),
      expectedDate: orderExpectedDate || undefined,
      notes: orderNotes,
      lines: orderLines.filter(line => line.productId).map(line => ({
        productId: line.productId,
        quantity: Number(line.quantity),
        unitCost: Number(line.unitCost)
      }))
    });
    if (order) setOrderModalOpen(false);
  };


  const receivingOrder = purchaseOrders.find((order) => order.id === receivingOrderId) || null;
  const openReceiving = (orderId: string) => {
    const order = purchaseOrders.find((item) => item.id === orderId);
    if (!order) return;
    setReceivingOrderId(orderId);
    setReceivedQuantities(Object.fromEntries(order.items.map(item => [
      item.productId, Math.max(0, item.orderedQuantity - item.receivedQuantity)
    ])));
    setReceiptNotes('');
  };
  const submitReceipt = async () => {
    if (!receivingOrderId || isReceiving) return;
    setIsReceiving(true);
    try {
      const receipt = await receivePurchaseOrder({
        orderId: receivingOrderId,
        quantities: receivedQuantities,
        notes: receiptNotes
      });
      if (receipt) setReceivingOrderId(null);
    } finally {
      setIsReceiving(false);
    }
  };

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
                      {!showArchived && <button type="button" onClick={() => openRefundForm(supplier.id)} title="Enregistrer un remboursement" className="rounded-lg px-2 py-1.5 text-[10px] font-bold text-indigo-700 hover:bg-indigo-50">Remboursement</button>}
                      {!showArchived && <button type="button" onClick={() => openPaymentForm(supplier.id)} title="Enregistrer un paiement" className="rounded-lg px-2 py-1.5 text-[10px] font-bold text-emerald-700 hover:bg-emerald-50">Paiement</button>}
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

      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">Commandes d’approvisionnement</h3>
            <p className="mt-1 text-xs text-slate-500">Suivez les livraisons et enregistrez les quantités réellement reçues.</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">{purchaseOrders.length} commande(s)</span>
            <button type="button" onClick={openOrderForm} disabled={!suppliers.some(item => item.active) || products.length === 0} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"><Plus className="h-3.5 w-3.5" /> Nouvelle commande</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[620px] text-left text-xs">
            <thead className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-500">
              <tr><th className="py-3 pr-3">Commande</th><th className="py-3 pr-3">Fournisseur</th><th className="py-3 pr-3">Date</th><th className="py-3 pr-3">État</th><th className="py-3 text-right">Action</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {purchaseOrders.map(order => (
                <tr key={order.id}>
                  <td className="py-3 pr-3 font-bold text-slate-800">{order.id}</td>
                  <td className="py-3 pr-3 text-slate-600">{order.supplierName}</td>
                  <td className="py-3 pr-3 text-slate-600">{order.orderDate}</td>
                  <td className="py-3 pr-3"><span className="rounded-lg bg-slate-100 px-2 py-1 font-semibold text-slate-700">{order.status}</span></td>
                  <td className="py-3 text-right">
                    {order.status === 'ordered' || order.status === 'partially_received' ? (
                      <button type="button" onClick={() => openReceiving(order.id)} className="rounded-lg bg-emerald-600 px-3 py-2 font-bold text-white hover:bg-emerald-700">Recevoir</button>
                    ) : <span className="text-slate-400">—</span>}
                  </td>
                </tr>
              ))}
              {purchaseOrders.length === 0 && <tr><td colSpan={5} className="py-8 text-center text-slate-400">Aucune commande fournisseur enregistrée.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>




      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center justify-between"><div><h3 className="text-sm font-extrabold text-slate-900">Historique des règlements</h3><p className="mt-1 text-xs text-slate-500">Paiements et avances enregistrés auprès des fournisseurs.</p></div><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">{supplierPayments.length}</span></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-xs"><thead className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-500"><tr><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Fournisseur</th><th className="py-2 pr-3">Mode</th><th className="py-2 pr-3">Référence</th><th className="py-2 text-right">Montant</th></tr></thead><tbody className="divide-y divide-slate-100">
          {supplierPayments.slice(0,12).map(payment => <tr key={payment.id}><td className="py-3 pr-3 text-slate-600">{new Date(payment.date).toLocaleDateString('fr-FR')}</td><td className="py-3 pr-3 font-semibold text-slate-800">{suppliers.find(item=>item.id===payment.supplierId)?.name || 'Fournisseur archivé'}</td><td className="py-3 pr-3 text-slate-600">{payment.paymentMethod.replace('_',' ')}</td><td className="py-3 pr-3 text-slate-500">{payment.reference || '—'}</td><td className="py-3 text-right font-bold text-slate-900">{payment.amount.toLocaleString('fr-FR')} {payment.currency}</td></tr>)}
          {supplierPayments.length===0 && <tr><td colSpan={5} className="py-8 text-center text-slate-400">Aucun règlement enregistré.</td></tr>}
        </tbody></table></div>
      </section>

      <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex items-center justify-between"><div><h3 className="text-sm font-extrabold text-slate-900">Grand livre fournisseurs</h3><p className="mt-1 text-xs text-slate-500">Historique chronologique des réceptions, règlements et remboursements. Les soldes sont calculés en FC.</p></div><span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">{supplierLedgerEntries.length} mouvement(s)</span></div>
        <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className="border-b border-slate-100 text-[10px] uppercase tracking-wider text-slate-500"><tr><th className="py-2 pr-3">Date</th><th className="py-2 pr-3">Fournisseur</th><th className="py-2 pr-3">Opération</th><th className="py-2 pr-3">Commande</th><th className="py-2 pr-3 text-right">Montant</th><th className="py-2 text-right">Variation dette</th></tr></thead><tbody className="divide-y divide-slate-100">
          {[...supplierLedgerEntries].sort((a,b) => Date.parse(b.date)-Date.parse(a.date)).slice(0,30).map(entry => <tr key={entry.id}><td className="py-3 pr-3 text-slate-600">{new Date(entry.date).toLocaleDateString('fr-FR')}</td><td className="py-3 pr-3 font-semibold text-slate-800">{suppliers.find(item => item.id===entry.supplierId)?.name || 'Fournisseur archivé'}</td><td className="py-3 pr-3 text-slate-600">{entry.type === 'goods_received' ? 'Réception' : entry.type === 'supplier_refund' ? 'Remboursement' : entry.type === 'credit_allocation' ? 'Affectation crédit' : entry.type === 'reversal' ? 'Annulation' : 'Paiement'}</td><td className="py-3 pr-3 text-slate-500">{entry.purchaseOrderId || 'Crédit non affecté'}</td><td className="py-3 pr-3 text-right text-slate-700">{entry.amountFC.toLocaleString('fr-FR')} FC</td><td className={`py-3 text-right font-bold ${entry.balanceDeltaFC > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{entry.balanceDeltaFC > 0 ? '+' : ''}{entry.balanceDeltaFC.toLocaleString('fr-FR')} FC</td></tr>)}
          {supplierLedgerEntries.length===0 && <tr><td colSpan={6} className="py-8 text-center text-slate-400">Aucun mouvement fournisseur enregistré.</td></tr>}
        </tbody></table></div>
        {supplierRefunds.length > 0 && <p className="text-[11px] text-slate-500">{supplierRefunds.length} remboursement(s) enregistré(s).</p>}
      </section>
      {paymentSupplier && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="my-auto w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3"><div><h3 className="text-lg font-extrabold text-slate-900">Règlement fournisseur</h3><p className="mt-1 text-xs text-slate-500">{paymentSupplier.name} · Les montants affectés aux commandes sont saisis en FC.</p></div><button type="button" onClick={() => setPaymentSupplierId(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button></div>
          <form onSubmit={submitSupplierPayment} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-700">Montant versé *<input required type="number" min="0.01" step="any" value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-700">Devise<select value={paymentCurrency} onChange={event => setPaymentCurrency(event.target.value as 'FC'|'USD')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="FC">FC</option><option value="USD">USD</option></select></label>
              <label className="text-xs font-semibold text-slate-700">Mode de paiement<select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value as typeof paymentMethod)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="especes">Espèces</option><option value="carte">Carte bancaire</option><option value="mobile_money">Mobile Money</option><option value="virement">Virement</option></select></label>
              <label className="text-xs font-semibold text-slate-700">Référence<input value={paymentReference} onChange={event => setPaymentReference(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" placeholder="N° transaction / reçu" /></label>
            </div>
            <div className="rounded-xl border border-slate-200 p-3">
              <div className="mb-2 flex items-center justify-between"><h4 className="text-xs font-extrabold text-slate-800">Affectation aux commandes (FC)</h4><span className="text-[10px] text-slate-500">Facultatif</span></div>
              <div className="space-y-2">
                {supplierOrders.filter(order => outstandingForOrder(order.id) > 0).map(order => <label key={order.id} className="grid grid-cols-1 gap-1 text-[11px] sm:grid-cols-[1fr_150px] sm:items-center"><span className="text-slate-700">{order.id} · Solde dû : <strong>{Math.round(outstandingForOrder(order.id)).toLocaleString('fr-FR')} FC</strong></span><input type="number" min="0" max={outstandingForOrder(order.id)} step="any" value={paymentAllocations[order.id] || ''} onChange={event => setPaymentAllocations(current => ({...current,[order.id]:event.target.value}))} placeholder="Montant affecté (FC)" className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs" /></label>)}
                {supplierOrders.every(order => outstandingForOrder(order.id) <= 0) && <p className="text-xs text-slate-500">Aucune dette de commande ouverte. Le paiement sera enregistré comme avance fournisseur.</p>}
              </div>
              <p className="mt-3 text-[11px] text-slate-500">Taux appliqué : 1 USD = {exchangeRateUSD.toLocaleString('fr-FR')} FC. La partie non affectée devient un crédit fournisseur disponible.</p>
            </div>
            <label className="block text-xs font-semibold text-slate-700">Notes<textarea rows={2} value={paymentNotes} onChange={event => setPaymentNotes(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" /></label>
            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end"><button type="button" onClick={() => setPaymentSupplierId(null)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600">Annuler</button><button type="submit" disabled={!Number(paymentAmount) || Number(paymentAmount)<=0} className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50">Enregistrer le paiement</button></div>
          </form>
        </div>
      </div>}

      {refundSupplier && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="my-auto w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3"><div><h3 className="text-lg font-extrabold text-slate-900">Remboursement fournisseur</h3><p className="mt-1 text-xs text-slate-500">{refundSupplier.name} · Le remboursement réduit uniquement une dette existante.</p></div><button type="button" onClick={() => setRefundSupplierId(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button></div>
          <form onSubmit={submitSupplierRefund} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-700">Montant remboursé *<input required type="number" min="0.01" step="any" value={refundAmount} onChange={event => setRefundAmount(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" /></label>
              <label className="text-xs font-semibold text-slate-700">Devise<select value={refundCurrency} onChange={event => setRefundCurrency(event.target.value as 'FC'|'USD')} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="FC">FC</option><option value="USD">USD</option></select></label>
              <label className="text-xs font-semibold text-slate-700">Mode de réception<select value={refundMethod} onChange={event => setRefundMethod(event.target.value as typeof refundMethod)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"><option value="especes">Espèces</option><option value="carte">Carte bancaire</option><option value="mobile_money">Mobile Money</option><option value="virement">Virement</option></select></label>
              <label className="text-xs font-semibold text-slate-700">Référence<input value={refundReference} onChange={event => setRefundReference(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" placeholder="N° reçu / transaction" /></label>
            </div>
            <div className="rounded-xl border border-slate-200 p-3"><h4 className="mb-2 text-xs font-extrabold text-slate-800">Imputation obligatoire (FC)</h4><div className="space-y-2">
              {refundOrders.filter(order => outstandingForRefund(order.id) > 0).map(order => <label key={order.id} className="grid grid-cols-1 gap-1 text-[11px] sm:grid-cols-[1fr_150px] sm:items-center"><span className="text-slate-700">{order.id} · Dette disponible : <strong>{Math.round(outstandingForRefund(order.id)).toLocaleString('fr-FR')} FC</strong></span><input type="number" min="0" max={outstandingForRefund(order.id)} step="any" value={refundAllocations[order.id] || ''} onChange={event => setRefundAllocations(current => ({...current,[order.id]:event.target.value}))} placeholder="Montant affecté (FC)" className="w-full rounded-lg border border-slate-200 px-2.5 py-2 text-xs" /></label>)}
              {refundOrders.every(order => outstandingForRefund(order.id) <= 0) && <p className="text-xs text-amber-700">Aucune dette de commande ouverte. Le remboursement d’une avance n’est pas encore pris en charge.</p>}
            </div><p className="mt-3 text-[11px] text-slate-500">Taux appliqué : 1 USD = {exchangeRateUSD.toLocaleString('fr-FR')} FC. Le total affecté doit égaler le montant converti en FC.</p></div>
            <label className="block text-xs font-semibold text-slate-700">Motif<input value={refundReason} onChange={event => setRefundReason(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" /></label>
            <label className="block text-xs font-semibold text-slate-700">Notes<textarea rows={2} value={refundNotes} onChange={event => setRefundNotes(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" /></label>
            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end"><button type="button" onClick={() => setRefundSupplierId(null)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600">Annuler</button><button type="submit" disabled={!Number(refundAmount) || Number(refundAmount)<=0 || refundOrders.every(order => outstandingForRefund(order.id)<=0)} className="rounded-xl bg-indigo-600 px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50">Enregistrer le remboursement</button></div>
          </form>
        </div>
      </div>}

            {orderModalOpen && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="my-auto w-full max-w-3xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h3 className="text-lg font-extrabold text-slate-900">Nouvelle commande fournisseur</h3><p className="mt-1 text-xs text-slate-500">La commande sera enregistrée sans modifier le stock. Celui-ci évoluera à la réception.</p></div>
            <button type="button" onClick={() => setOrderModalOpen(false)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
          </div>
          <form onSubmit={submitOrder} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-semibold text-slate-700">Fournisseur *
                <select required value={orderSupplierId} onChange={event => setOrderSupplierId(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
                  <option value="">Choisir un fournisseur</option>
                  {suppliers.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-700">Devise
                <select value={orderCurrency} onChange={event => setOrderCurrency(event.target.value as 'FC' | 'USD')} className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm"><option value="FC">Franc congolais (FC)</option><option value="USD">Dollar américain (USD)</option></select>
              </label>
              <label className="text-xs font-semibold text-slate-700">Taux FC pour 1 USD
                <input type="number" min="0.0001" step="any" required value={orderRate} onChange={event => setOrderRate(event.target.value)} disabled={orderCurrency === 'FC'} className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm disabled:opacity-50" />
              </label>
              <label className="text-xs font-semibold text-slate-700">Livraison prévue
                <input type="date" value={orderExpectedDate} onChange={event => setOrderExpectedDate(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm" />
              </label>
            </div>
            <div className="space-y-3">
              <div className="flex items-center justify-between"><h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">Articles commandés</h4><button type="button" onClick={() => setOrderLines(lines => [...lines, { productId: '', quantity: '1', unitCost: '0' }])} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700">Ajouter un article</button></div>
              {orderLines.map((line,index) => <div key={index} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-100 p-3 sm:grid-cols-[minmax(0,1fr)_100px_130px_32px] sm:items-end">
                <label className="text-[11px] font-semibold text-slate-600">Article
                  <select required value={line.productId} onChange={event => setOrderLines(lines => lines.map((item,i) => i===index ? {...item,productId:event.target.value} : item))} className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm"><option value="">Choisir un article</option>{products.map(product => <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}</select>
                </label>
                <label className="text-[11px] font-semibold text-slate-600">Quantité
                  <input required type="number" min="1" step="1" value={line.quantity} onChange={event => setOrderLines(lines => lines.map((item,i) => i===index ? {...item,quantity:event.target.value} : item))} className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm" />
                </label>
                <label className="text-[11px] font-semibold text-slate-600">Coût unitaire ({orderCurrency})
                  <input required type="number" min="0" step="any" value={line.unitCost} onChange={event => setOrderLines(lines => lines.map((item,i) => i===index ? {...item,unitCost:event.target.value} : item))} className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm" />
                </label>
                <button type="button" disabled={orderLines.length===1} onClick={() => setOrderLines(lines => lines.filter((_,i)=>i!==index))} className="rounded-lg p-2 text-rose-600 hover:bg-rose-50 disabled:opacity-30" aria-label="Supprimer la ligne"><X className="h-4 w-4" /></button>
              </div>)}
              <div className="text-right text-sm font-extrabold text-slate-900">Total estimé : {orderLines.reduce((sum,line)=>sum+(Number(line.quantity)||0)*(Number(line.unitCost)||0),0).toLocaleString('fr-FR')} {orderCurrency}</div>
            </div>
            <label className="block text-xs font-semibold text-slate-700">Notes<textarea rows={2} value={orderNotes} onChange={event => setOrderNotes(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" /></label>
            <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setOrderModalOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600">Annuler</button>
              <button type="submit" disabled={!orderSupplierId || !orderLines.some(line=>line.productId)} className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50">Créer la commande</button>
            </div>
          </form>
        </div>
      </div>}

            {receivingOrder && <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 p-3 backdrop-blur-sm sm:items-center sm:p-4">
        <div className="my-auto w-full max-w-2xl rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><h3 className="text-lg font-extrabold text-slate-900">Réception de marchandises</h3><p className="mt-1 text-xs text-slate-500">{receivingOrder.id} · {receivingOrder.supplierName}</p></div>
            <button type="button" onClick={() => setReceivingOrderId(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
          </div>
          <div className="space-y-3">
            {receivingOrder.items.map(item => {
              const product = products.find(candidate => candidate.id === item.productId);
              const remaining = Math.max(0, item.orderedQuantity - item.receivedQuantity);
              return <div key={item.productId} className="grid grid-cols-1 gap-2 rounded-xl border border-slate-100 p-3 sm:grid-cols-[1fr_120px] sm:items-center">
                <div><p className="text-sm font-bold text-slate-800">{item.productName}</p><p className="mt-1 text-[11px] text-slate-500">Commandé : {item.orderedQuantity} · Déjà reçu : {item.receivedQuantity} · Reliquat : {remaining} · Stock actuel : {product?.stockQuantity ?? '—'}</p></div>
                <label className="text-[11px] font-semibold text-slate-600">Quantité reçue<input type="number" min="0" max={remaining} step="1" value={receivedQuantities[item.productId] ?? 0} onChange={event => setReceivedQuantities(current => ({ ...current, [item.productId]: Number(event.target.value) }))} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" /></label>
              </div>;
            })}
            <label className="block text-xs font-semibold text-slate-700">Note de réception (facultatif)<textarea rows={2} value={receiptNotes} onChange={event => setReceiptNotes(event.target.value)} className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm" /></label>
            <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900">Seules les quantités saisies seront ajoutées au stock. Les quantités restantes resteront ouvertes sur la commande.</p>
          </div>
          <div className="mt-5 flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:justify-end">
            <button type="button" onClick={() => setReceivingOrderId(null)} className="rounded-xl border border-slate-200 px-4 py-2.5 text-xs font-bold text-slate-600">Annuler</button>
            <button type="button" onClick={() => void submitReceipt()} disabled={isReceiving || !Object.values(receivedQuantities).some(quantity => quantity > 0)} className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white disabled:opacity-50">{isReceiving ? 'Enregistrement…' : 'Confirmer la réception'}</button>
          </div>
        </div>
      </div>}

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
