import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import { OpsCard, OpsChips, OpsCode, OpsError, OpsMuted, OpsRow, OpsScreen, OpsStat, OpsStatGrid, OpsTitle, dateOnly, inr, opsStyles } from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';
import { ratePct } from '@/services/newSupplierOpsRules';

type F = 'ALL' | 'PENDING' | 'ACCEPTED' | 'REJECTED';
const PENDING = ['Sent', 'Viewed', 'Quoted', 'Negotiating'];

/** Quotations the supplier sent (new_business_chat_quotations, RLS: own rows). Negotiation happens in the shared Business Chat. */
export default function NewSupplierQuotations() {
  const router = useRouter();
  const [rows, setRows] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<F>('ALL');
  const load = useCallback(async () => {
    const r = await newSupplierOpsService.listQuotations();
    if (r.ok) { setRows(r.data); setError(null); } else setError(r.error);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const sent = rows.filter((r) => r.status !== 'Draft');
  const accepted = sent.filter((r) => r.status === 'Accepted').length;
  const rejected = sent.filter((r) => ['Rejected', 'Expired'].includes(r.status)).length;
  const withPo = sent.filter((r) => r.linked_purchase_order_id).length;
  const stats = useMemo(() => ({
    total: sent.length, accepted, rejected, pending: sent.filter((r) => PENDING.includes(r.status)).length,
    acceptance: ratePct(accepted, sent.length), conversion: ratePct(withPo, sent.length),
  }), [sent, accepted, rejected, withPo]);
  const shown = rows.filter((r) => f === 'ALL' || (f === 'PENDING' ? PENDING.includes(r.status) : f === 'ACCEPTED' ? r.status === 'Accepted' : ['Rejected', 'Expired'].includes(r.status)));
  const pct = (v: number | null) => (v === null ? 'n/a' : `${v}%`);

  return (
    <OpsScreen title="Quotations" onRefresh={load}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      <OpsStatGrid>
        <OpsStat label="SENT" value={String(stats.total)} />
        <OpsStat label="PENDING" value={String(stats.pending)} />
        <OpsStat label="ACCEPTED" value={String(stats.accepted)} sub={`acceptance ${pct(stats.acceptance)}`} />
        <OpsStat label="QUOTE TO ORDER" value={pct(stats.conversion)} sub={`${withPo} became purchase orders`} />
      </OpsStatGrid>
      <OpsChips<F> options={[{ key: 'ALL', label: 'All' }, { key: 'PENDING', label: 'Pending' }, { key: 'ACCEPTED', label: 'Accepted' }, { key: 'REJECTED', label: 'Rejected / expired' }]} value={f} onChange={setF} />
      {!error && rows.length === 0 ? <EmptyState icon="document-text-outline" title="No quotations yet" description="Quotations you send from the Business Chat or an open request appear here." /> : null}
      {shown.map((q) => (
        <OpsCard key={q.id} onPress={() => router.push({ pathname: '/supplier/newDirectManufacturerChat', params: { conversationId: q.conversation_id } } as any)}>
          <View style={opsStyles.rowGap}>
            <View style={{ flex: 1 }}><OpsCode>{q.id}</OpsCode></View>
            <StatusBadge label={q.status} tone={q.status === 'Accepted' ? 'green' : ['Rejected', 'Expired'].includes(q.status) ? 'red' : 'amber'} />
          </View>
          <OpsTitle>{q.material_name} · {Number(q.required_quantity)} {q.unit}</OpsTitle>
          <OpsRow label="Quoted price" value={q.quoted_price_per_unit == null ? 'Not quoted yet' : `${inr(q.quoted_price_per_unit)} / ${q.unit}`} />
          <OpsRow label="Delivery date" value={dateOnly(q.expected_delivery_date)} />
          <OpsMuted>{q.linked_purchase_order_id ? 'Converted to a purchase order.' : 'Tap to open the chat.'}</OpsMuted>
        </OpsCard>
      ))}
    </OpsScreen>
  );
}
