import React, { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import {
  OpsCard, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateOnly, dateTime, inr, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { subscribeSupplierChanges } from '@/services/newSupplierRealtimeService';
import {
  newSupplierOpsService, type Receivable, type SupplierPo, type SupplierShipment,
} from '@/services/newSupplierOpsService';
import {
  SHIPMENT_STAGE_LABEL, billableInvoiceQuantity, canSupplierDeclinePo, classifySupplierOrder, computeInvoiceTotals, remainingToShip, validateNewShipmentQuantity,
} from '@/services/newSupplierOpsRules';

type Listing = { id: string; name: string; godownId: string | null; godownName: string; availableKg: number; reservedKg: number };

/** Supplier purchase-order detail: accept, credit terms, shipments (partial allowed), invoice. All data from Supabase. */
export default function NewSupplierOrderDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [po, setPo] = useState<SupplierPo | null>(null);
  const [history, setHistory] = useState<{ toStatus: string; note: string; createdAt: string }[]>([]);
  const [ships, setShips] = useState<SupplierShipment[]>([]);
  const [listings, setListings] = useState<Listing[]>([]);
  const [invoice, setInvoice] = useState<Receivable | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shipQty, setShipQty] = useState('');
  const [listingId, setListingId] = useState<string | null>(null);
  const [creditDays, setCreditDays] = useState('');
  const [taxRate, setTaxRate] = useState('');
  const [declineReason, setDeclineReason] = useState('');

  const load = useCallback(async () => {
    const r = await newSupplierOpsService.getPurchaseOrder(String(id));
    if (!r.ok) { setError(r.error); return; }
    setError(null); setPo(r.data.po); setHistory(r.data.history);
    const [s, l, inv] = await Promise.all([
      newSupplierOpsService.listShipments(String(id)), newSupplierOpsService.listMyListings(), newSupplierOpsService.listReceivables(),
    ]);
    if (s.ok) setShips(s.data);
    if (l.ok) setListings(l.data);
    if (inv.ok) setInvoice(inv.data.find((x) => x.purchase_order_id === String(id)) ?? null);
  }, [id]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  // Live updates: payment/credit, receipts and inspection change the PO; shipment stages change shipments.
  const supplierUserId = useAppStore((s) => s.customerUser?.id);
  useEffect(() => subscribeSupplierChanges(supplierUserId, () => { void load(); }, undefined, ['orders', 'shipments']), [supplierUserId, load]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, okMsg: string) => {
    setBusy(true);
    const r: any = await fn();
    setBusy(false);
    if (!r.ok) showToast(r.error); else { showToast(okMsg); await load(); }
    return r.ok as boolean;
  };

  if (error) return <OpsScreen title="Order"><OpsError message={error} onRetry={load} /></OpsScreen>;
  if (!po) return <OpsScreen title="Order"><OpsMuted>Loading…</OpsMuted></OpsScreen>;

  const bucket = classifySupplierOrder(po, ships);
  const remaining = remainingToShip(po.quantity, ships);
  const matching = listings.filter((l) => l.name.toLowerCase() === po.materialName.toLowerCase());
  const canShip = po.supplierConfirmedAt && ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED'].includes(po.status);
  const billQty = billableInvoiceQuantity(po);
  const invPreview = billQty === null ? null : computeInvoiceTotals(Math.round(billQty * po.pricePerUnit * 100) / 100, Number(taxRate));
  const canDecline = canSupplierDeclinePo(po) && !ships.some((s) => s.stage !== 'CANCELLED');

  return (
    <OpsScreen title={po.poNumber}>
      <OpsCard>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}><OpsCode>{po.manufacturerName || 'Manufacturer'}</OpsCode></View>
          <StatusBadge label={bucket} tone={bucket === 'COMPLETED' ? 'green' : bucket === 'CANCELLED' ? 'red' : 'amber'} />
        </View>
        <OpsTitle>{po.materialName}</OpsTitle>
        <OpsRow label="Quantity" value={`${po.quantity} ${po.unit}`} />
        <OpsRow label="Final agreed price" value={`${inr(po.pricePerUnit)} / ${po.unit}`} />
        <OpsRow label="Total" value={inr(po.totalAmount)} />
        <OpsRow label="Payment" value={`${po.paymentStatus} · ${po.paymentTerms}`} />
        <OpsRow label="Order status" value={po.status.replace(/_/g, ' ')} />
        <OpsRow label="Delivery date" value={dateOnly(po.expectedDeliveryDate)} />
        <OpsRow label="Deliver to" value={po.deliveryLocation} />
        {po.status !== 'AWAITING_PAYMENT' ? (
          <>
            <OpsRow label="Manufacturer received" value={po.receivedQuantity ? `${po.receivedQuantity} ${po.unit}` : 'Not yet inspected'} />
            {po.receivedQuantity ? <OpsRow label="Accepted / rejected" value={`${po.acceptedQuantity} / ${po.rejectedQuantity} ${po.unit}`} /> : null}
          </>
        ) : null}
      </OpsCard>

      {po.conversationId ? (
        <Button title="Open business chat" variant="secondary" compact onPress={() => router.push({ pathname: '/supplier/newDirectManufacturerChat', params: { conversationId: po.conversationId } } as any)} />
      ) : null}

      {po.status === 'AWAITING_PAYMENT' ? (
        <OpsCard>
          <OpsTitle>Awaiting payment</OpsTitle>
          <OpsMuted>The order stays here until the manufacturer pays, or you grant credit terms. Payment collection is handled separately.</OpsMuted>
          <Input label="Credit days (1 to 180)" keyboardType="number-pad" value={creditDays} onChangeText={setCreditDays} />
          <Button title="Grant credit terms" compact loading={busy} onPress={() => {
            const d = Number(creditDays);
            if (!Number.isInteger(d) || d < 1 || d > 180) { showToast('Enter credit days between 1 and 180.'); return; }
            void run(() => newSupplierOpsService.grantCredit(po.id, d), 'Credit terms granted.');
          }} />
        </OpsCard>
      ) : null}

      {po.status === 'CONFIRMED' && !po.supplierConfirmedAt ? (
        <Button title="Accept order for fulfilment" loading={busy} onPress={() => run(() => newSupplierOpsService.confirmPurchaseOrder(po.id), 'Order accepted.')} />
      ) : null}

      {canDecline ? (
        <OpsCard>
          <OpsTitle>Decline this order</OpsTitle>
          <OpsMuted>Possible before payment, or on credit terms before any shipment starts. The manufacturer sees your reason in the order history.</OpsMuted>
          <Input label="Reason for declining" value={declineReason} onChangeText={setDeclineReason} />
          <Button title="Decline order" variant="danger" compact loading={busy} onPress={() => {
            if (declineReason.trim().length < 3) { showToast('Enter a reason for declining (at least 3 characters).'); return; }
            void run(() => newSupplierOpsService.declinePurchaseOrder(po.id, declineReason), 'Order declined.').then((ok) => { if (ok) setDeclineReason(''); });
          }} />
        </OpsCard>
      ) : null}
      {po.status === 'CANCELLED' && po.cancelledReason ? <OpsMuted>{`Cancelled: ${po.cancelledReason}`}</OpsMuted> : null}

      <OpsH>Shipments</OpsH>
      {ships.length === 0 ? <OpsMuted>No shipment started yet.</OpsMuted> : null}
      {ships.map((s) => (
        <OpsCard key={s.id} onPress={() => router.push({ pathname: '/supplier/newManageDelivery', params: { shipmentId: s.id } } as any)}>
          <View style={opsStyles.rowGap}>
            <View style={{ flex: 1 }}><OpsCode>{s.shipmentRef}</OpsCode></View>
            <StatusBadge label={SHIPMENT_STAGE_LABEL[s.stage]} tone={s.stage === 'DELIVERED' ? 'green' : s.stage === 'CANCELLED' ? 'red' : 'blue'} />
          </View>
          <OpsMuted>{s.quantity} {s.unit}{s.trackingReference ? ` · ${s.trackingReference}` : ''}{s.expectedArrival ? ` · due ${s.expectedArrival}` : ''}</OpsMuted>
          <OpsMuted>Tap to manage delivery</OpsMuted>
        </OpsCard>
      ))}

      {canShip && remaining > 0 ? (
        <OpsCard>
          <OpsTitle>Start preparation</OpsTitle>
          <OpsMuted>{remaining} {po.unit} not yet planned for shipment. You can ship in parts.</OpsMuted>
          <Input label={`Shipment quantity (${po.unit})`} keyboardType="decimal-pad" value={shipQty} onChangeText={setShipQty} />
          {matching.length > 0 ? (
            <>
              <OpsMuted>Dispatch from (your listing and godown)</OpsMuted>
              <View style={opsStyles.wrap}>
                {matching.map((l) => (
                  <Pressable key={l.id} onPress={() => setListingId(listingId === l.id ? null : l.id)}>
                    <StatusBadge label={`${l.godownName || 'No godown'} · ${l.availableKg} kg available`} tone={listingId === l.id ? 'green' : 'grey'} />
                  </Pressable>
                ))}
              </View>
              <OpsMuted>When a listing is chosen, dispatch deducts the shipped kilograms from its available stock and refuses if there is not enough.</OpsMuted>
            </>
          ) : <OpsMuted>No listing of this material found; the shipment will not be tied to a godown.</OpsMuted>}
          <Button title="Start preparing" compact loading={busy} onPress={() => {
            const err = validateNewShipmentQuantity(shipQty, remaining);
            if (err) { showToast(err); return; }
            const l = matching.find((m) => m.id === listingId);
            void run(() => newSupplierOpsService.createShipment(po.id, Number(shipQty), l?.godownId ?? null, l?.id ?? null), 'Preparation started.').then((ok) => { if (ok) setShipQty(''); });
          }} />
        </OpsCard>
      ) : null}

      <OpsH>Invoice</OpsH>
      {invoice ? (
        <OpsCard onPress={() => router.push('/supplier/invoices' as any)}>
          <OpsCode>{invoice.invoice_number}</OpsCode>
          <OpsRow label="Total" value={inr(invoice.total_amount)} />
          <OpsRow label="Outstanding" value={inr(invoice.outstanding_amount)} />
          <OpsMuted>Tap to open invoices and receivables</OpsMuted>
        </OpsCard>
      ) : po.status === 'AWAITING_PAYMENT' || po.status === 'CANCELLED' ? (
        <OpsMuted>An invoice can be generated once the order is confirmed.</OpsMuted>
      ) : (
        <OpsCard>
          <OpsMuted>Enter the tax rate that applies to this sale (0 if none). Nothing is assumed.</OpsMuted>
          <OpsMuted>{billQty === null
            ? 'Nothing was accepted at inspection, so there is nothing to invoice.'
            : po.receivedQuantity ? `Bills the ${billQty} ${po.unit} the manufacturer accepted; rejected quantity is not billed.` : `Bills the ordered ${billQty} ${po.unit}. After inspection, only the accepted quantity can be billed.`}</OpsMuted>
          <Input label="Tax rate (%)" keyboardType="decimal-pad" value={taxRate} onChangeText={setTaxRate} />
          {invPreview ? <Text>{`Subtotal ${inr(invPreview.subtotal)} · tax ${inr(invPreview.tax)} · total ${inr(invPreview.total)}`}</Text> : null}
          <Button title="Generate invoice" compact loading={busy} onPress={() => {
            if (!invPreview) { showToast('Enter a valid tax rate (0 to 100).'); return; }
            void run(() => newSupplierOpsService.generateInvoice(po.id, Number(taxRate)), 'Invoice generated.');
          }} />
        </OpsCard>
      )}

      <OpsH>Order history</OpsH>
      {history.map((h, i) => (
        <OpsMuted key={i}>{dateTime(h.createdAt)} · {h.toStatus.replace(/_/g, ' ')}{h.note ? ` · ${h.note}` : ''}</OpsMuted>
      ))}
    </OpsScreen>
  );
}
