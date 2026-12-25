import { doc, getFirestore, runTransaction, type Firestore } from 'firebase/firestore';
import { auth } from './firebase';
import type { PendingSyncMutation } from './syncOutbox';
import type { SyncActor, SyncAdapter } from './syncCoordinator';

const db = getFirestore(auth.app);

const collections = new Set([
  'products',
  'customers',
  'suppliers',
  'sales',
  'expenses',
  'cashSessions'
]);

const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.keys(record).sort().reduce<Record<string, unknown>>(
      (result, key) => {
        result[key] = canonicalize(record[key]);
        return result;
      },
      {}
    );
  }
  return value;
};

const samePayload = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

const validatePayload = (
  mutation: PendingSyncMutation,
  actor: SyncActor
): Record<string, unknown> => {
  const payload = mutation.payload;
  if (!payload) throw new Error('Contenu manquant : création Firebase refusée.');

  if (mutation.entity === 'settings') {
    if (mutation.documentId !== 'main') {
      throw new Error('Les paramètres doivent cibler le document principal.');
    }
    return payload;
  }

  if (mutation.entity === 'saleRefundOperations') {
    const before = payload.saleBefore as Record<string, unknown> | undefined;
    const after = payload.saleAfter as Record<string, unknown> | undefined;
    const customerBefore = payload.customerBefore as Record<string, unknown> | undefined;
    const customerAfter = payload.customerAfter as Record<string, unknown> | undefined;
    const movements = payload.stockMovements as Record<string, unknown>[] | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || payload.createdAt !== mutation.createdAt
      || typeof payload.saleId !== 'string' || !payload.saleId.trim()
      || !before || !after || before.status !== 'complete' || after.status !== 'refunded'
      || (before.syncId || before.id) !== payload.saleId || (after.syncId || after.id) !== payload.saleId
      || before.id !== after.id || before.date !== after.date || before.total !== after.total
      || after.refundOperationId !== mutation.documentId
      || JSON.stringify(before.items) !== JSON.stringify(after.items)
      || !Array.isArray(movements) || movements.length === 0
      || Boolean(customerBefore) !== Boolean(customerAfter)
      || Boolean(before.customerId) !== Boolean(customerBefore)) {
      throw new Error('Agrégat de remboursement invalide.');
    }
    if (customerBefore && customerAfter) {
      const expectedDebt = before.paymentMethod === 'credit'
        ? Number(customerBefore.debtBalance) - Number(before.total)
        : Number(customerBefore.debtBalance);
      if (customerBefore.id !== before.customerId || customerAfter.id !== before.customerId
        || customerAfter.createdAt !== customerBefore.createdAt
        || customerAfter.revision !== Number(customerBefore.revision ?? 0) + 1
        || customerAfter.totalSpent !== Math.max(0, Number(customerBefore.totalSpent) - Number(before.total))
        || customerAfter.ordersCount !== Math.max(0, Number(customerBefore.ordersCount) - 1)
        || customerAfter.loyaltyPoints !== Math.max(0, Number(customerBefore.loyaltyPoints) - Math.floor(Number(before.total) / 5))
        || customerAfter.debtBalance !== expectedDebt
        || (before.paymentMethod === 'credit' && Number(customerBefore.debtBalance) < Number(before.total))) {
        throw new Error('Instantané client invalide dans le remboursement.');
      }
    }
    const seen = new Set<string>();
    for (const movement of movements) {
      if (typeof movement.id !== 'string' || !movement.id.trim() || movement.id.includes('/')
        || seen.has(movement.id) || movement.createdBy !== actor.uid
        || movement.reason !== 'refund' || movement.referenceId !== payload.saleId
        || typeof movement.productId !== 'string' || !movement.productId.trim()
        || typeof movement.quantityDelta !== 'number' || !Number.isSafeInteger(movement.quantityDelta)
        || movement.quantityDelta <= 0 || movement.createdAt !== mutation.createdAt) {
        throw new Error('Mouvement de stock invalide dans le remboursement.');
      }
      seen.add(movement.id);
    }
    const productBefore = payload.productsBefore as Record<string, Record<string, unknown>> | undefined;
    const productAfter = payload.productsAfter as Record<string, Record<string, unknown>> | undefined;
    const stockDeltas = payload.stockDeltas as Record<string, number> | undefined;
    if (!productBefore || !productAfter || !stockDeltas
      || Object.keys(productBefore).length !== movements.length
      || Object.keys(productAfter).length !== movements.length
      || Object.keys(stockDeltas).length !== movements.length) {
      throw new Error('Instantanés de stock manquants dans le remboursement.');
    }
    const movementByProduct = new Map(movements.map(item => [String(item.productId), item]));
    for (const productId of Object.keys(productBefore)) {
      const beforeProduct = productBefore[productId];
      const afterProduct = productAfter[productId];
      const delta = stockDeltas[productId];
      const movement = movementByProduct.get(productId);
      if (!beforeProduct || !afterProduct || beforeProduct.id !== productId || afterProduct.id !== productId
        || !movement || movement.quantityDelta !== delta || delta <= 0
        || !Number.isSafeInteger(beforeProduct.stockQuantity)
        || afterProduct.stockQuantity !== Number(beforeProduct.stockQuantity) + delta
        || afterProduct.revision !== Number(beforeProduct.revision ?? 0) + 1
        || afterProduct.lastStockOperationId !== mutation.documentId) {
        throw new Error('Instantané de stock incohérent dans le remboursement.');
      }
    }
    return payload;
  }

  if (mutation.entity === 'customerDebtOperations') {
    const before = payload.customerBefore as Record<string, unknown> | undefined;
    const after = payload.customerAfter as Record<string, unknown> | undefined;
    const transaction = payload.transaction as Record<string, unknown> | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || payload.createdAt !== mutation.createdAt
      || typeof payload.customerId !== 'string' || !payload.customerId.trim()
      || !before || !after || !transaction
      || before.id !== payload.customerId || after.id !== payload.customerId
      || transaction.id !== mutation.documentId || transaction.customerId !== payload.customerId
      || transaction.createdBy !== actor.uid || transaction.date !== mutation.createdAt
      || typeof transaction.cashierName !== 'string' || !transaction.cashierName.trim()
      || payload.amount !== transaction.amount
      || typeof transaction.amount !== 'number' || !Number.isFinite(transaction.amount) || transaction.amount <= 0
      || typeof before.debtBalance !== 'number' || !Number.isFinite(before.debtBalance)
      || typeof after.debtBalance !== 'number' || !Number.isFinite(after.debtBalance)
      || transaction.balanceBefore !== before.debtBalance || transaction.balanceAfter !== after.debtBalance
      || before.debtBalance - transaction.amount !== after.debtBalance
      || after.createdAt !== before.createdAt
      || after.revision !== Number(before.revision ?? 0) + 1) {
      throw new Error('Agrégat de règlement de dette client invalide.');
    }
    return payload;
  }

  if (mutation.entity === 'saleOperations') {
    const sale = payload.sale as Record<string, unknown> | undefined;
    const before = payload.customerBefore as Record<string, unknown> | undefined;
    const after = payload.customerAfter as Record<string, unknown> | undefined;
    const movements = payload.stockMovements as Record<string, unknown>[] | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || payload.createdAt !== mutation.createdAt
      || !sale || sale.syncId !== mutation.documentId || sale.status !== 'complete'
      || !Array.isArray(sale.items) || sale.items.length === 0
      || !Array.isArray(movements) || movements.length === 0
      || Boolean(before) !== Boolean(after)
      || (sale.paymentMethod === 'credit' && (!sale.customerId || !before || !after))
      || (before && (before.id !== sale.customerId || after?.id !== sale.customerId
        || after?.createdAt !== before.createdAt
        || after?.revision !== Number(before.revision ?? 0) + 1))) {
      throw new Error('Agrégat de synchronisation de vente invalide.');
    }
    const seenMovements = new Set<string>();
    for (const movement of movements) {
      if (typeof movement.id !== 'string' || !movement.id.trim() || movement.id.includes('/')
        || seenMovements.has(movement.id) || movement.createdBy !== actor.uid
        || movement.reason !== 'sale' || movement.referenceId !== mutation.documentId
        || typeof movement.productId !== 'string' || !movement.productId.trim()
        || typeof movement.quantityDelta !== 'number' || !Number.isFinite(movement.quantityDelta) || movement.quantityDelta >= 0
        || movement.createdAt !== mutation.createdAt) {
        throw new Error('Mouvement de stock invalide dans l’agrégat de vente.');
      }
      seenMovements.add(movement.id);
    }
    const productBefore = payload.productsBefore as Record<string, Record<string, unknown>> | undefined;
    const productAfter = payload.productsAfter as Record<string, Record<string, unknown>> | undefined;
    const stockDeltas = payload.stockDeltas as Record<string, number> | undefined;
    if (!productBefore || !productAfter || !stockDeltas
      || Object.keys(productBefore).length !== movements.length
      || Object.keys(productAfter).length !== movements.length
      || Object.keys(stockDeltas).length !== movements.length) {
      throw new Error('Instantanés de stock manquants dans l’agrégat de vente.');
    }
    const movementByProduct = new Map(movements.map(item => [String(item.productId), item]));
    for (const productId of Object.keys(productBefore)) {
      const beforeProduct = productBefore[productId];
      const afterProduct = productAfter[productId];
      const delta = stockDeltas[productId];
      const movement = movementByProduct.get(productId);
      if (!beforeProduct || !afterProduct || beforeProduct.id !== productId || afterProduct.id !== productId
        || !movement || movement.quantityDelta !== delta || delta >= 0
        || !Number.isSafeInteger(beforeProduct.stockQuantity)
        || Number(beforeProduct.stockQuantity) + delta < 0
        || afterProduct.stockQuantity !== Number(beforeProduct.stockQuantity) + delta
        || afterProduct.revision !== Number(beforeProduct.revision ?? 0) + 1
        || afterProduct.lastStockOperationId !== mutation.documentId) {
        throw new Error('Instantané de stock incohérent dans l’agrégat de vente.');
      }
    }
    return payload;
  }

  if (mutation.entity === 'purchaseOrderOperations') {
    const order = payload.order as Record<string, unknown> | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || typeof payload.createdAt !== 'string'
      || !Number.isFinite(Date.parse(payload.createdAt)) || !order || typeof order !== 'object'
      || Array.isArray(order) || order.id !== mutation.documentId
      || typeof order.supplierId !== 'string' || !order.supplierId.trim()
      || !['FC', 'USD'].includes(String(order.currency)) || order.status !== 'ordered'
      || !Array.isArray(order.items) || order.items.length === 0) {
      throw new Error('Contenu de synchronisation de commande fournisseur invalide.');
    }
    return payload;
  }

  if (mutation.entity === 'purchaseReceiptOperations') {
    const receipt = payload.receipt as Record<string, unknown> | undefined;
    const order = payload.order as Record<string, unknown> | undefined;
    const ledger = payload.ledgerEntry as Record<string, unknown> | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.idempotencyKey !== mutation.documentId || payload.createdBy !== actor.uid
      || typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt))
      || !receipt || receipt.idempotencyKey !== mutation.documentId
      || !Array.isArray(receipt.items) || receipt.items.length === 0
      || !order || typeof order.id !== 'string' || receipt.purchaseOrderId !== order.id
      || !Array.isArray(payload.products) || payload.products.length === 0
      || !payload.productsBefore || typeof payload.productsBefore !== 'object' || Array.isArray(payload.productsBefore)
      || !payload.productsAfter || typeof payload.productsAfter !== 'object' || Array.isArray(payload.productsAfter)
      || !payload.stockDeltas || typeof payload.stockDeltas !== 'object' || Array.isArray(payload.stockDeltas)
      || !Array.isArray(payload.stockMovements)
      || !ledger || ledger.sourceId !== receipt.id || ledger.supplierId !== receipt.supplierId) {
      throw new Error('Contenu de synchronisation de réception fournisseur invalide.');
    }
    const receiptItems = receipt.items as Record<string, unknown>[];
    const beforeMap=payload.productsBefore as Record<string,Record<string,unknown>>;
    const afterMap=payload.productsAfter as Record<string,Record<string,unknown>>;
    const deltas=payload.stockDeltas as Record<string,number>;
    const movements=payload.stockMovements as Record<string,unknown>[];
    if(movements.length!==receiptItems.length||Object.keys(beforeMap).length!==receiptItems.length
      ||Object.keys(afterMap).length!==receiptItems.length||Object.keys(deltas).length!==receiptItems.length)
      throw new Error('Instantanés de stock incomplets dans la réception fournisseur.');
    const itemByProduct=new Map(receiptItems.map(item=>[String(item.productId),item]));
    const movementIds=new Set<string>();
    for(const productId of Object.keys(beforeMap)){
      const before=beforeMap[productId],after=afterMap[productId],item=itemByProduct.get(productId);
      const movement=movements.find(entry=>entry.productId===productId),delta=deltas[productId];
      if(!item||!before||!after||before.id!==productId||after.id!==productId||!Number.isSafeInteger(delta)
        ||delta!==item.quantityReceived||!Number.isSafeInteger(before.stockQuantity)
        ||after.stockQuantity!==Number(before.stockQuantity)+delta||after.revision!==Number(before.revision??0)+1
        ||after.lastStockOperationId!==mutation.documentId||!movement||typeof movement.id!=='string'||!movement.id
        ||movement.id.includes('/')||movementIds.has(movement.id)||movement.quantityDelta!==delta
        ||movement.reason!=='restock'||movement.referenceId!==receipt.id||movement.createdBy!==actor.uid
        ||movement.createdAt!==mutation.createdAt) throw new Error('Instantané ou mouvement de stock invalide dans la réception fournisseur.');
      movementIds.add(movement.id);
    }
    return payload;
  }

  if (mutation.entity === 'stocktakeOperations') {
    const before = payload.productsBefore as Record<string, Record<string, unknown>> | undefined;
    const after = payload.productsAfter as Record<string, Record<string, unknown>> | undefined;
    const deltas = payload.stockDeltas as Record<string, number> | undefined;
    const movements = payload.stockMovements as Record<string, unknown>[] | undefined;
    const lines = payload.lines as Record<string, unknown>[] | undefined;
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || payload.createdBy !== actor.uid || payload.createdAt !== mutation.createdAt
      || typeof payload.reason !== 'string' || !payload.reason.trim() || payload.reason.length > 240
      || !before || !after || !deltas || !Array.isArray(movements) || !Array.isArray(lines)
      || lines.length === 0 || lines.length > 150 || movements.length > 150
      || Object.keys(before).length !== movements.length || Object.keys(after).length !== movements.length
      || Object.keys(deltas).length !== movements.length) {
      throw new Error('Agrégat d’inventaire physique invalide.');
    }
    const seenLines = new Set<string>();
    for (const line of lines) {
      const productId = line.productId;
      if (typeof productId !== 'string' || seenLines.has(productId)
        || !Number.isSafeInteger(line.quantityBefore) || Number(line.quantityBefore) < 0
        || !Number.isSafeInteger(line.quantityCounted) || Number(line.quantityCounted) < 0
        || line.quantityDelta !== Number(line.quantityCounted) - Number(line.quantityBefore)) {
        throw new Error('Ligne de comptage d’inventaire incohérente.');
      }
      seenLines.add(productId);
    }
    const movementIds = new Set<string>();
    for (const productId of Object.keys(before)) {
      const productBefore = before[productId];
      const productAfter = after[productId];
      const delta = deltas[productId];
      const movement = movements.find(item => item.productId === productId);
      if (!productBefore || !productAfter || productBefore.id !== productId || productAfter.id !== productId
        || !Number.isSafeInteger(productBefore.stockQuantity) || Number(productBefore.stockQuantity) < 0
        || !Number.isSafeInteger(delta) || delta === 0
        || productAfter.stockQuantity !== Number(productBefore.stockQuantity) + delta
        || productAfter.stockQuantity < 0
        || productAfter.revision !== Number(productBefore.revision ?? 0) + 1
        || productAfter.lastStockOperationId !== mutation.documentId
        || !movement || typeof movement.id !== 'string'
        || movement.id !== 'stocktake:' + mutation.documentId + ':' + productId
        || movementIds.has(movement.id) || movement.quantityDelta !== delta
        || movement.reason !== 'adjustment' || movement.referenceId !== mutation.documentId
        || movement.createdAt !== payload.createdAt || movement.createdBy !== actor.uid) {
        throw new Error('Instantané ou mouvement de stock invalide dans l’inventaire physique.');
      }
      const line = lines.find(item => item.productId === productId);
      if (!line || line.quantityBefore !== productBefore.stockQuantity
        || line.quantityCounted !== productAfter.stockQuantity || line.quantityDelta !== delta) {
        throw new Error('Le comptage ne correspond pas aux instantanés de stock.');
      }
      movementIds.add(movement.id);
    }
    if (lines.filter(line => Number(line.quantityDelta) !== 0).length !== movements.length) {
      throw new Error('Le nombre d’écarts ne correspond pas aux mouvements de stock.');
    }
    return payload;
  }

  if (mutation.entity === 'stockAdjustmentOperations') {
    const before=payload.productBefore as Record<string,unknown>|undefined;
    const after=payload.productAfter as Record<string,unknown>|undefined;
    const movement=payload.movement as Record<string,unknown>|undefined;
    const delta=payload.quantityDelta;
    if(mutation.operation!=='create'||payload.id!==mutation.documentId||payload.createdBy!==actor.uid
      ||typeof payload.productId!=='string'||!payload.productId.trim()
      ||!before||!after||!movement||typeof payload.reason!=='string'||!payload.reason.trim()
      ||typeof payload.createdAt!=='string'||!Number.isFinite(Date.parse(payload.createdAt))
      ||!Number.isSafeInteger(delta)||delta===0||before.id!==after.id||before.id!==payload.productId
      ||!Number.isSafeInteger(before.stockQuantity)||Number(before.stockQuantity)<0
      ||after.stockQuantity!==Number(before.stockQuantity)+Number(delta)||after.stockQuantity<0
      ||after.revision!==Number(before.revision??0)+1||after.lastStockOperationId!==mutation.documentId
      ||movement.id!=='adjustment:'+mutation.documentId+':'+String(payload.productId)
      ||movement.productId!==payload.productId||movement.quantityDelta!==delta||movement.reason!=='adjustment'
      ||movement.referenceId!==mutation.documentId||movement.createdAt!==payload.createdAt||movement.createdBy!==actor.uid){
      throw new Error('Contenu de synchronisation de l’ajustement de stock invalide.');
    }
    return payload;
  }

  if (mutation.entity === 'supplierFinancialOperations') {
    if (mutation.operation !== 'create' || payload.id !== mutation.documentId
      || !['payment', 'refund'].includes(String(payload.operation))
      || typeof payload.supplierId !== 'string' || !payload.supplierId.trim()
      || typeof payload.createdAt !== 'string' || !Number.isFinite(Date.parse(payload.createdAt))
      || payload.createdBy !== actor.uid
      || !payload.transaction || typeof payload.transaction !== 'object'
      || Array.isArray(payload.transaction)
      || !Array.isArray(payload.ledgerEntries) || payload.ledgerEntries.length === 0) {
      throw new Error('Contenu de synchronisation financière fournisseur invalide.');
    }
    const transaction = payload.transaction as Record<string, unknown>;
    const expectedActorField = payload.operation === 'payment' ? transaction.createdBy : transaction.receivedBy;
    if (transaction.id !== mutation.documentId || transaction.supplierId !== payload.supplierId
      || typeof expectedActorField !== 'string' || !expectedActorField.trim()) {
      throw new Error('Identité de la transaction fournisseur incohérente.');
    }
    const seen = new Set<string>();
    for (const rawEntry of payload.ledgerEntries) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new Error('Écriture comptable fournisseur invalide.');
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.id !== 'string' || !entry.id.trim() || entry.id.includes('/')
        || seen.has(entry.id) || entry.supplierId !== payload.supplierId
        || entry.sourceId !== mutation.documentId
        || typeof entry.createdBy !== 'string' || !entry.createdBy.trim()
        || !Number.isFinite(entry.balanceDeltaFC) || !Number.isFinite(entry.amountFC)
        || !Number.isFinite(Date.parse(String(entry.date)))) {
        throw new Error('Écriture comptable fournisseur incohérente.');
      }
      seen.add(entry.id);
      if ((payload.operation === 'payment' && entry.type !== 'payment')
        || (payload.operation === 'refund' && entry.type !== 'supplier_refund')) {
        throw new Error('Type d’écriture comptable fournisseur incompatible.');
      }
    }
    return payload;
  }

  if (mutation.entity === 'stockMovements') {
    if (payload.id !== mutation.documentId || payload.createdBy !== actor.uid) {
      throw new Error('Identité ou auteur du mouvement de stock incohérent.');
    }
    if (typeof payload.productId !== 'string'
      || !payload.productId.trim()
      || typeof payload.createdAt !== 'string'
      || !Number.isFinite(payload.quantityDelta)
      || payload.quantityDelta === 0
      || !['sale', 'refund', 'restock', 'adjustment'].includes(String(payload.reason))) {
      throw new Error('Contenu du mouvement de stock invalide.');
    }
    return payload;
  }

  if (!collections.has(mutation.entity)) {
    throw new Error(`Collection non prise en charge : ${mutation.entity}.`);
  }

  const storageId = mutation.entity === 'sales' && typeof payload.syncId === 'string'
    ? payload.syncId
    : payload.id;

  if (typeof storageId !== 'string' || storageId !== mutation.documentId) {
    throw new Error('L’identifiant technique du contenu ne correspond pas à la cible.');
  }
  if (typeof payload.id !== 'string' || !payload.id.trim()) {
    throw new Error('Identifiant métier manquant.');
  }
  return payload;
};

/**
 * Safe first-stage Firebase adapter.
 *
 * CREATE is idempotent and never overwrites an existing different document.
 * Product/customer/supplier UPDATE uses an expected revision in a Firestore transaction:
 * - matching revision: write the complete next document with revision + 1;
 * - exact already-applied retry: acknowledge idempotently;
 * - stale or missing document: reject as a conflict.
 * Other updates and all deletes remain disabled pending their own policies.
 * The coordinator invokes this adapter after identity and role checks.
 */
export const createFirebaseSyncAdapter = (database: Firestore = db): SyncAdapter => ({
  async apply(mutation, actor) {
    if (mutation.storeId !== actor.storeId) {
      throw new Error('La mutation ne correspond pas à la boutique authentifiée.');
    }
    const isVersionedUpdate = mutation.operation === 'update'
      && (mutation.entity === 'products' || mutation.entity === 'customers' || mutation.entity === 'suppliers'
        || mutation.entity === 'expenses' || mutation.entity === 'cashSessions');
    const isFinancialDelete = mutation.operation === 'delete'
      && (mutation.entity === 'expenses' || mutation.entity === 'cashSessions');
    if (mutation.operation !== 'create' && !isVersionedUpdate && !isFinancialDelete) {
      throw new Error('Synchronisation bloquée : opération non autorisée pour cette collection.');
    }

    if (mutation.entity === 'purchaseReceiptOperations') {
      const aggregate=validatePayload(mutation,actor);
      const before=aggregate.productsBefore as Record<string,Record<string,unknown>>;
      const after=aggregate.productsAfter as Record<string,Record<string,unknown>>;
      const movements=aggregate.stockMovements as Record<string,unknown>[];
      const operationRef=doc(database,'stores',mutation.storeId,'purchaseReceiptOperations',mutation.documentId);
      const movementRefs=movements.map(item=>doc(database,'stores',mutation.storeId,'stockMovements',String(item.id)));
      const productIds=Object.keys(before).sort();
      const productRefs=productIds.map(id=>doc(database,'stores',mutation.storeId,'products',id));
      await runTransaction(database,async transaction=>{
        const operationSnapshot=await transaction.get(operationRef);
        if(operationSnapshot.exists()){
          if(samePayload(operationSnapshot.data(),aggregate))return;
          throw new Error('Conflit : cette réception fournisseur existe déjà avec un autre contenu.');
        }
        const movementSnapshots=[]; for(const ref of movementRefs)movementSnapshots.push(await transaction.get(ref));
        const productSnapshots=[]; for(const ref of productRefs)productSnapshots.push(await transaction.get(ref));
        if(movementSnapshots.some(snapshot=>snapshot.exists()))throw new Error('Conflit : un mouvement de réception existe déjà.');
        if(productSnapshots.some((snapshot,index)=>!snapshot.exists()||!samePayload(snapshot.data(),before[productIds[index]])))
          throw new Error('Conflit de stock : un produit a changé depuis la préparation de la réception.');
        productRefs.forEach((ref,index)=>transaction.set(ref,after[productIds[index]]));
        movementRefs.forEach((ref,index)=>transaction.set(ref,movements[index]));
        transaction.set(operationRef,aggregate);
      });
      return;
    }

    if (mutation.entity === 'stocktakeOperations') {
      const aggregate = validatePayload(mutation, actor);
      const before = aggregate.productsBefore as Record<string, Record<string, unknown>>;
      const after = aggregate.productsAfter as Record<string, Record<string, unknown>>;
      const movements = aggregate.stockMovements as Record<string, Record<string, unknown>>[];
      const productIds = Object.keys(before).sort();
      const operationRef = doc(database, 'stores', mutation.storeId, 'stocktakeOperations', mutation.documentId);
      const productRefs = productIds.map(id => doc(database, 'stores', mutation.storeId, 'products', id));
      const movementRefs = movements.map(item => doc(database, 'stores', mutation.storeId, 'stockMovements', String(item.id)));
      await runTransaction(database, async transaction => {
        const operationSnapshot = await transaction.get(operationRef);
        if (operationSnapshot.exists()) {
          if (samePayload(operationSnapshot.data(), aggregate)) return;
          throw new Error('Conflit : cet inventaire existe déjà avec un contenu différent.');
        }
        const productSnapshots = [];
        for (const reference of productRefs) productSnapshots.push(await transaction.get(reference));
        const movementSnapshots = [];
        for (const reference of movementRefs) movementSnapshots.push(await transaction.get(reference));
        if (productSnapshots.some((snapshot, index) =>
          !snapshot.exists() || !samePayload(snapshot.data(), before[productIds[index]]))) {
          throw new Error('Conflit de stock : un produit a changé depuis le comptage physique.');
        }
        if (movementSnapshots.some(snapshot => snapshot.exists())) {
          throw new Error('Conflit : un mouvement de cet inventaire existe déjà.');
        }
        productRefs.forEach((reference, index) => transaction.set(reference, after[productIds[index]]));
        movementRefs.forEach((reference, index) => transaction.set(reference, movements[index]));
        transaction.set(operationRef, aggregate);
      });
      return;
    }

    if (mutation.entity === 'stockAdjustmentOperations') {
      const event=validatePayload(mutation,actor);
      const before=event.productBefore as Record<string,unknown>;
      const after=event.productAfter as Record<string,unknown>;
      const movement=event.movement as Record<string,unknown>;
      const operationRef=doc(database,'stores',mutation.storeId,'stockAdjustmentOperations',mutation.documentId);
      const productRef=doc(database,'stores',mutation.storeId,'products',String(event.productId));
      const movementRef=doc(database,'stores',mutation.storeId,'stockMovements',String(movement.id));
      await runTransaction(database,async transaction=>{
        const operationSnapshot=await transaction.get(operationRef);
        if(operationSnapshot.exists()){
          if(samePayload(operationSnapshot.data(),event))return;
          throw new Error('Conflit : cet ajustement existe déjà avec un autre contenu.');
        }
        const productSnapshot=await transaction.get(productRef);
        const movementSnapshot=await transaction.get(movementRef);
        if(!productSnapshot.exists()||!samePayload(productSnapshot.data(),before))
          throw new Error('Conflit de stock : le produit a changé depuis la préparation de l’ajustement.');
        if(movementSnapshot.exists())throw new Error('Conflit : le mouvement de stock existe déjà.');
        transaction.update(productRef,after);
        transaction.set(movementRef,movement);
        transaction.set(operationRef,event);
      });
      return;
    }

    if (mutation.entity === 'saleRefundOperations') {
      const aggregate = validatePayload(mutation, actor);
      const saleBefore = aggregate.saleBefore as Record<string, unknown>;
      const saleAfter = aggregate.saleAfter as Record<string, unknown>;
      const customerBefore = aggregate.customerBefore as Record<string, unknown> | undefined;
      const customerAfter = aggregate.customerAfter as Record<string, unknown> | undefined;
      const movements = aggregate.stockMovements as Record<string, unknown>[];
      const operationRef = doc(database, 'stores', mutation.storeId, 'saleRefundOperations', mutation.documentId);
      const saleRef = doc(database, 'stores', mutation.storeId, 'sales', String(aggregate.saleId));
      const movementRefs = movements.map(item =>
        doc(database, 'stores', mutation.storeId, 'stockMovements', String(item.id))
      );
      const productBefore = aggregate.productsBefore as Record<string, Record<string, unknown>>;
      const productAfter = aggregate.productsAfter as Record<string, Record<string, unknown>>;
      const productIds = Object.keys(productBefore).sort();
      const productRefs = productIds.map(productId =>
        doc(database, 'stores', mutation.storeId, 'products', productId)
      );
      const customerRef = customerBefore
        ? doc(database, 'stores', mutation.storeId, 'customers', String(customerBefore.id))
        : undefined;
      await runTransaction(database, async transaction => {
        const operationSnapshot = await transaction.get(operationRef);
        if (operationSnapshot.exists()) {
          if (samePayload(operationSnapshot.data(), aggregate)) return;
          throw new Error('Conflit : cet événement de remboursement existe déjà avec un autre contenu.');
        }
        const saleSnapshot = await transaction.get(saleRef);
        const movementSnapshots = [];
        for (const reference of movementRefs) movementSnapshots.push(await transaction.get(reference));
        const customerSnapshot = customerRef ? await transaction.get(customerRef) : undefined;
        const productSnapshots = [];
        for (const reference of productRefs) productSnapshots.push(await transaction.get(reference));
        if (!saleSnapshot.exists() || !samePayload(saleSnapshot.data(), saleBefore)) {
          throw new Error('Conflit : la vente distante a changé ou n’existe pas.');
        }
        if (movementSnapshots.some(snapshot => snapshot.exists())) {
          throw new Error('Conflit : un mouvement de stock de ce remboursement existe déjà.');
        }
        if (productSnapshots.some((snapshot, index) =>
          !snapshot.exists() || !samePayload(snapshot.data(), productBefore[productIds[index]]))) {
          throw new Error('Conflit de stock : un produit a changé depuis la préparation du remboursement.');
        }
        if (customerBefore && customerAfter && customerSnapshot) {
          if (!customerSnapshot.exists() || !samePayload(customerSnapshot.data(), customerBefore)) {
            throw new Error('Conflit : la fiche client a changé depuis la préparation du remboursement.');
          }
          transaction.set(customerRef!, customerAfter);
        }
        productRefs.forEach((reference, index) => transaction.set(reference, productAfter[productIds[index]]));
        transaction.update(saleRef, { ...saleAfter });
        movementRefs.forEach((reference, index) => transaction.set(reference, movements[index]));
        transaction.set(operationRef, aggregate);
      });
      return;
    }

    if (mutation.entity === 'customerDebtOperations') {
      const aggregate = validatePayload(mutation, actor);
      const before = aggregate.customerBefore as Record<string, unknown>;
      const after = aggregate.customerAfter as Record<string, unknown>;
      const operationRef = doc(database, 'stores', mutation.storeId, 'customerDebtOperations', mutation.documentId);
      const customerRef = doc(database, 'stores', mutation.storeId, 'customers', String(aggregate.customerId));
      await runTransaction(database, async transactionDb => {
        const operationSnapshot = await transactionDb.get(operationRef);
        if (operationSnapshot.exists()) {
          if (samePayload(operationSnapshot.data(), aggregate)) return;
          throw new Error('Conflit : ce règlement client existe déjà avec un autre contenu.');
        }
        const customerSnapshot = await transactionDb.get(customerRef);
        if (!customerSnapshot.exists() || !samePayload(customerSnapshot.data(), before)) {
          throw new Error('Conflit de révision : la fiche client a changé depuis la préparation du règlement.');
        }
        transactionDb.set(customerRef, after);
        transactionDb.set(operationRef, aggregate);
      });
      return;
    }

    if (mutation.entity === 'saleOperations') {
      const aggregate = validatePayload(mutation, actor);
      const sale = aggregate.sale as Record<string, unknown>;
      const movements = aggregate.stockMovements as Record<string, unknown>[];
      const before = aggregate.customerBefore as Record<string, unknown> | undefined;
      const after = aggregate.customerAfter as Record<string, unknown> | undefined;
      const operationRef = doc(database, 'stores', mutation.storeId, 'saleOperations', mutation.documentId);
      const saleRef = doc(database, 'stores', mutation.storeId, 'sales', mutation.documentId);
      const movementRefs = movements.map(item =>
        doc(database, 'stores', mutation.storeId, 'stockMovements', String(item.id))
      );
      const productBefore = aggregate.productsBefore as Record<string, Record<string, unknown>>;
      const productAfter = aggregate.productsAfter as Record<string, Record<string, unknown>>;
      const productIds = Object.keys(productBefore).sort();
      const productRefs = productIds.map(productId =>
        doc(database, 'stores', mutation.storeId, 'products', productId)
      );
      const customerRef = before
        ? doc(database, 'stores', mutation.storeId, 'customers', String(before.id))
        : undefined;

      await runTransaction(database, async transaction => {
        const operationSnapshot = await transaction.get(operationRef);
        if (operationSnapshot.exists()) {
          if (samePayload(operationSnapshot.data(), aggregate)) return;
          throw new Error('Conflit de création : cette opération de vente existe déjà avec un autre contenu.');
        }
        const saleSnapshot = await transaction.get(saleRef);
        const movementSnapshots = [];
        for (const reference of movementRefs) movementSnapshots.push(await transaction.get(reference));
        const customerSnapshot = customerRef ? await transaction.get(customerRef) : undefined;
        const productSnapshots = [];
        for (const reference of productRefs) productSnapshots.push(await transaction.get(reference));

        if (saleSnapshot.exists() || movementSnapshots.some(snapshot => snapshot.exists())) {
          throw new Error('Conflit de vente : un document lié existe déjà sans son agrégat.');
        }
        if (productSnapshots.some((snapshot, index) =>
          !snapshot.exists() || !samePayload(snapshot.data(), productBefore[productIds[index]]))) {
          throw new Error('Conflit de stock : un produit a changé depuis la préparation de la vente.');
        }
        if (before && after && customerSnapshot) {
          if (!customerSnapshot.exists()) {
            throw new Error('Conflit de client : la fiche liée à cette vente n’existe plus.');
          }
          const current = customerSnapshot.data();
          if (!samePayload(current, before)) {
            throw new Error('Conflit de révision : la fiche client a changé depuis la préparation de la vente.');
          }
          transaction.set(customerRef!, after);
        }
        productRefs.forEach((reference, index) => transaction.set(reference, productAfter[productIds[index]]));
        transaction.set(saleRef, sale);
        movementRefs.forEach((reference, index) => transaction.set(reference, movements[index]));
        transaction.set(operationRef, aggregate);
      });
      return;
    }

    if (mutation.operation === 'delete') {
      const base = mutation.basePayload;
      if (!base || base.id !== mutation.documentId
        || (mutation.entity !== 'expenses' && mutation.entity !== 'cashSessions')) {
        throw new Error('Suppression financière invalide : état de référence absent.');
      }
      const target = doc(database, 'stores', mutation.storeId, mutation.entity, mutation.documentId);
      await runTransaction(database, async transaction => {
        const snapshot = await transaction.get(target);
        if (!snapshot.exists()) return;
        if (!samePayload(snapshot.data(), base)) {
          throw new Error('Conflit de suppression : le document financier a changé depuis sa sélection.');
        }
        transaction.delete(target);
      });
      return;
    }

    const payload = validatePayload(mutation, actor);
    const target = mutation.entity === 'settings'
      ? doc(database, 'stores', mutation.storeId, 'settings', 'main')
      : doc(database, 'stores', mutation.storeId, mutation.entity, mutation.documentId);

    await runTransaction(database, async (transaction) => {
      const snapshot = await transaction.get(target);
      if (mutation.operation === 'create') {
        if (snapshot.exists()) {
          if (samePayload(snapshot.data(), payload)) return;
          throw new Error(
            `Conflit de création : le document ${mutation.documentId} existe déjà avec un contenu différent.`
          );
        }
        transaction.set(target, payload);
        return;
      }

      const expectedRevision = mutation.expectedRevision;
      if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0) {
        throw new Error('Révision attendue absente ou invalide.');
      }
      if (!snapshot.exists()) {
        throw new Error(`Conflit de modification : le document ${mutation.documentId} n’existe plus.`);
      }
      const current = snapshot.data();
      const currentRevision = current.revision === undefined ? 0 : current.revision;
      if (!Number.isInteger(currentRevision) || currentRevision < 0) {
        throw new Error('Révision distante invalide : modification refusée.');
      }
      const nextPayload = { ...payload, revision: expectedRevision + 1 };
      if (currentRevision === expectedRevision + 1 && samePayload(current, nextPayload)) return;
      if (currentRevision !== expectedRevision) {
        throw new Error(
          `Conflit de révision : ${mutation.documentId} est en version ${currentRevision}, version attendue ${expectedRevision}.`
        );
      }
      transaction.set(target, nextPayload);
    });
  }
});
