import React, { useCallback, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import { EmptyState } from '@/components/common/EmptyState';
import {
  OpsCard, OpsChips, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsStat, OpsStatGrid, OpsTitle, dateOnly, inr, opsStyles,
} from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { newSupplierOpsService, type Receivable, type SupplierPo } from '@/services/newSupplierOpsService';
import { PAYMENT_STATE_LABEL, summariseReceivables, validateReceiptInput, type PaymentState } from '@/services/newSupplierOpsRules';

type Filter = 'ALL' | PaymentState;
const MODES = ['BANK_TRANSFER', 'CASH', 'CHEQUE', 'UPI', 'OTHER'] as const;

function esc(s: unknown) { return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string)); }

/** Print / save-as-PDF of a real invoice record (web). Nothing is added that is not on the invoice. */
function printInvoice(r: Receivable, manufacturer: string) {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  const w = window.open('', '_blank');
  if (!w) return false;
  w.document.write(`<html><head><title>${esc(r.invoice_number)}</title><style>body{font-family:Arial;padding:24px;max-width:640px;margin:auto}td,th{padding:6px;border-bottom:1px solid #ddd;text-align:left}</style></head><body>
<h2>Invoice ${esc(r.invoice_number)}</h2><p>Manufacturer: ${esc(manufacturer)}<br/>Invoice date: ${esc(r.invoice_date)} · Due: ${esc(r.due_date)}</p>
<table width="100%"><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Amount</th></tr>
<tr><td>${esc(r.material_name)}</td><td>${esc(r.quantity)} ${esc(r.unit)}</td><td>Rs. ${(r.subtotal / r.quantity).toFixed(2)}</td><td>Rs. ${r.subtotal.toFixed(2)}</td></tr></table>
<p>Tax (${esc(r.tax_rate)}%): Rs. ${r.tax_amount.toFixed(2)}<br/><b>Total: Rs. ${r.total_amount.toFixed(2)}</b><br/>Received: Rs. ${r.amount_received.toFixed(2)} · Outstanding: Rs. ${r.outstanding_amount.toFixed(2)}<br/>Status: ${esc(r.payment_state)}</p>
<script>window.onload=function(){window.print()}</script></body></html>`);
  w.document.close();
  return true;
}

/** Supplier invoices and receivables. Invoices come from real purchase orders; received amounts come only from verified
 *  payment history plus receipts the supplier explicitly records. No payment is processed here. */
export default function NewSupplierInvoices() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<Receivable[]>([]);
  const [pos, setPos] = useState<SupplierPo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [openId, setOpenId] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<Record<string, { id: string; amount: number; mode: string; reference: string; receivedOn: string }[]>>({});
  const [verified, setVerified] = useState<Record<string, { amount: number; reference: string | null; paidAt: string | null }[]>>({});
  const [amt, setAmt] = useState(''); const [mode, setMode] = useState<(typeof MODES)[number]>('BANK_TRANSFER'); const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [r, p] = await Promise.all([newSupplierOpsService.listReceivables(), newSupplierOpsService.listPurchaseOrders()]);
    if (!r.ok) { setError(r.error); return; }
    setError(null); setRows(r.data);
    if (p.ok) setPos(p.data);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const summary = useMemo(() => summariseReceivables(rows), [rows]);
  const shown = rows.filter((r) => filter === 'ALL' || r.payment_state === filter);
  const manufacturerOf = (poId: string) => pos.find((p) => p.id === poId)?.manufacturerName ?? '';
  const invoiced = new Set(rows.map((r) => r.purchase_order_id));
  const uninvoiced = pos.filter((p) => !invoiced.has(p.id) && !['AWAITING_PAYMENT', 'CANCELLED'].includes(p.status));

  const open = async (r: Receivable) => {
    const next = openId === r.invoice_id ? null : r.invoice_id;
    setOpenId(next); setAmt(''); setRef('');
    if (next) {
      const [a, b] = await Promise.all([newSupplierOpsService.listReceipts(r.invoice_id), newSupplierOpsService.listVerifiedPayments(r.purchase_order_id)]);
      if (a.ok) setReceipts((x) => ({ ...x, [r.invoice_id]: a.data }));
      if (b.ok) setVerified((x) => ({ ...x, [r.invoice_id]: b.data }));
    }
  };

  const record = async (r: Receivable) => {
    const err = validateReceiptInput(amt, r.outstanding_amount);
    if (err) { showToast(err); return; }
    setBusy(true);
    const res = await newSupplierOpsService.recordReceipt(r.invoice_id, Number(amt), mode, ref);
    setBusy(false);
    if (!res.ok) { showToast(res.error); return; }
    showToast('Receipt recorded.'); setAmt(''); setRef(''); await load();
    const a = await newSupplierOpsService.listReceipts(r.invoice_id); if (a.ok) setReceipts((x) => ({ ...x, [r.invoice_id]: a.data }));
  };

  const filters: { key: Filter; label: string }[] = [
    { key: 'ALL', label: 'All' }, { key: 'UNPAID', label: 'Unpaid' }, { key: 'PARTIALLY_PAID', label: 'Partially paid' },
    { key: 'OVERDUE', label: 'Overdue' }, { key: 'PAID', label: 'Paid' },
  ];

  return (
    <OpsScreen title="Invoices & Receivables" onRefresh={load}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      <OpsStatGrid>
        <OpsStat label="INVOICED" value={inr(summary.invoiced)} />
        <OpsStat label="RECEIVED" value={inr(summary.received)} />
        <OpsStat label="OUTSTANDING" value={inr(summary.outstanding)} />
        <OpsStat label="OVERDUE" value={inr(summary.overdueAmount)} sub={`${summary.overdueCount} invoice(s)`} />
      </OpsStatGrid>
      {uninvoiced.length > 0 ? (
        <>
          <OpsH>Orders without an invoice ({uninvoiced.length})</OpsH>
          {uninvoiced.map((p) => (
            <OpsCard key={p.id} onPress={() => router.push({ pathname: '/supplier/order/[id]', params: { id: p.id } } as any)}>
              <OpsCode>{p.poNumber} · {p.manufacturerName}</OpsCode>
              <OpsMuted>{p.materialName} · {inr(p.totalAmount)} · tap to generate the invoice</OpsMuted>
            </OpsCard>
          ))}
        </>
      ) : null}
      <OpsChips options={filters} value={filter} onChange={setFilter} />
      {rows.length === 0 && !error ? <EmptyState icon="receipt-outline" title="No invoices yet" description="Generate an invoice from a confirmed purchase order. Nothing is shown as paid unless a verified payment or a recorded receipt exists." /> : null}
      {shown.map((r) => {
        const st = PAYMENT_STATE_LABEL[r.payment_state as PaymentState] ?? { label: r.payment_state, tone: 'grey' as const };
        const isOpen = openId === r.invoice_id;
        return (
          <OpsCard key={r.invoice_id} onPress={() => open(r)}>
            <View style={opsStyles.rowGap}>
              <View style={{ flex: 1 }}><OpsCode>{r.invoice_number}</OpsCode></View>
              <StatusBadge label={st.label} tone={st.tone} />
            </View>
            <OpsTitle>{r.material_name} · {r.quantity} {r.unit}</OpsTitle>
            <OpsRow label="Manufacturer" value={manufacturerOf(r.purchase_order_id)} />
            <OpsRow label="Total (incl. tax)" value={inr(r.total_amount)} />
            <OpsRow label="Received" value={inr(r.amount_received)} />
            <OpsRow label="Outstanding" value={inr(r.outstanding_amount)} />
            <OpsRow label="Invoice / due date" value={`${dateOnly(r.invoice_date)} / ${dateOnly(r.due_date)}`} />
            {isOpen ? (
              <>
                <OpsRow label="Subtotal" value={inr(r.subtotal)} />
                <OpsRow label={`Tax (${r.tax_rate}%)`} value={inr(r.tax_amount)} />
                <OpsH>Payment history</OpsH>
                {(verified[r.invoice_id] ?? []).map((v, i) => <OpsMuted key={`v${i}`}>Verified online payment {inr(v.amount)}{v.reference ? ` · ${v.reference}` : ''}</OpsMuted>)}
                {(receipts[r.invoice_id] ?? []).map((x) => <OpsMuted key={x.id}>{dateOnly(x.receivedOn)} · {x.mode.replace('_', ' ')} · {inr(x.amount)}{x.reference ? ` · ${x.reference}` : ''}</OpsMuted>)}
                {(verified[r.invoice_id] ?? []).length + (receipts[r.invoice_id] ?? []).length === 0 ? <OpsMuted>No payments or receipts yet.</OpsMuted> : null}
                {r.outstanding_amount > 0 && r.status === 'ISSUED' ? (
                  <>
                    <OpsH>Record a receipt</OpsH>
                    <OpsMuted>For money you received outside the app (bank transfer, cash, cheque, UPI).</OpsMuted>
                    <Input label="Amount (Rs.)" keyboardType="decimal-pad" value={amt} onChangeText={setAmt} />
                    <OpsChips options={MODES.map((m) => ({ key: m, label: m.replace('_', ' ') }))} value={mode} onChange={setMode} />
                    <Input label="Reference (UTR / cheque no.)" value={ref} onChangeText={setRef} />
                    <Button title="Record receipt" compact loading={busy} onPress={() => record(r)} />
                  </>
                ) : null}
                <View style={opsStyles.wrap}>
                  <Button title="Print / save as PDF" compact variant="secondary" onPress={() => { if (!printInvoice(r, manufacturerOf(r.purchase_order_id))) showToast('Printing is available in the web app.'); }} />
                  <Button title="View order" compact variant="secondary" onPress={() => router.push({ pathname: '/supplier/order/[id]', params: { id: r.purchase_order_id } } as any)} />
                </View>
              </>
            ) : <OpsMuted>Tap for details</OpsMuted>}
          </OpsCard>
        );
      })}
    </OpsScreen>
  );
}
