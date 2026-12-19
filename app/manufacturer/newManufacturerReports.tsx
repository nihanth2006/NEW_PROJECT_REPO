import React, { useCallback, useState } from 'react';
import { ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { newMfgBackend } from '@/services/newMfgBackendService';
import { formatINR } from '@/utils/format';
import { newAnalytics } from '@/services/newAnalyticsService';
import { newRowsToCsv, newSummaryToCsv, newReportRange } from '@/services/newReportExport';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: 'daily', label: 'Daily', range: () => { const r = newReportRange('daily'); return [r.from, r.to]; } },
  { key: 'weekly', label: 'Weekly', range: () => { const r = newReportRange('weekly'); return [r.from, r.to]; } },
  { key: '30', label: 'Last 30 days', range: () => [iso(new Date(Date.now() - 29 * 86400000)), iso(new Date())] },
  { key: '90', label: 'Last 90 days', range: () => [iso(new Date(Date.now() - 89 * 86400000)), iso(new Date())] },
  { key: 'ytd', label: 'This year', range: () => [`${new Date().getFullYear()}-01-01`, iso(new Date())] },
];

/** Every figure is computed by the server from real records; empty periods show zeros, never sample data. */
export default function NewManufacturerReportsScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [preset, setPreset] = useState('30');
  const [data, setData] = useState<any | null>(null);
  const [sales, setSales] = useState<any | null>(null);
  const [salesErr, setSalesErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (key: string) => {
    const [from, to] = (PRESETS.find((p) => p.key === key) ?? PRESETS[0]).range();
    setBusy(true);
    try {
      setData(await newMfgBackend.report(from, to));
      try { setSales(await newAnalytics.manufacturer(from, to)); setSalesErr(null); }
      catch (e: any) { setSales(null); setSalesErr(e?.message ?? 'Sales analytics unavailable.'); }
    }
    catch (e: any) { showToast(e?.message ?? 'Could not load the report.'); }
    finally { setBusy(false); }
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(preset); }, [load, preset]));

  const csv = () => {
    if (!data) return '';
    const parts: string[] = [newSummaryToCsv({ purchasing: data.purchasing, receiving: data.receiving, production: data.production, quality: data.quality, sales: data.sales, outlets: data.outlets, stock: data.stock })];
    if (Array.isArray(data.cost) && data.cost.length) parts.push(newRowsToCsv(data.cost));
    if (sales) {
      parts.push(newSummaryToCsv({ orders: sales.orders, dispatch: sales.dispatch, delivery: sales.delivery, revenue: { total: sales.revenue?.total }, recipes: sales.recipes, qc: sales.qc, preservation: sales.preservation, feedback: sales.feedback }));
      if (Array.isArray(sales.productSales)) parts.push(newRowsToCsv(sales.productSales));
      if (Array.isArray(sales.revenue?.monthly)) parts.push(newRowsToCsv(sales.revenue.monthly));
    }
    return parts.join('\r\n');
  };
  const exportCsv = async () => { try { await Share.share({ message: csv(), title: `PicklePro report ${data?.range?.from}–${data?.range?.to}` }); } catch { /* user dismissed */ } };

  const line = (k: string, v: string | number) => (
    <View key={k} style={styles.line}><Text style={styles.muted}>{k}</Text><Text style={styles.val}>{v}</Text></View>
  );
  const sec = (title: string, children: React.ReactNode) => (
    <View style={styles.card}><FrostedBackdrop /><Text style={styles.h}>{title}</Text>{children}</View>
  );
  const d = data;
  const yieldPct = d && Number(d.production.plannedKg) > 0 ? Math.round((Number(d.production.producedKg) / Number(d.production.plannedKg)) * 100) : null;
  const passTotal = d ? d.quality.approved + d.quality.rejected + d.quality.needsReview : 0;

  return (
    <BurgundyCanvas>
      <TopBar title="Business Reports" showBack avatarText="BR" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.row}>
          {PRESETS.map((p) => <Button key={p.key} title={p.label} compact variant={preset === p.key ? 'primary' : 'secondary'} onPress={() => setPreset(p.key)} />)}
        </View>
        {busy && !d ? <Text style={styles.muted}>Loading…</Text> : null}
        {d ? (
          <>
            <Text style={styles.muted}>{d.range.from} to {d.range.to}</Text>
            {sec('Purchasing', <>
              {line('Purchase orders', d.purchasing.poCount)}
              {line('Ordered value', formatINR(Number(d.purchasing.orderedValue)))}
              {line('Paid (verified payments)', formatINR(Number(d.purchasing.paidValue)))}
              {d.purchasing.bySupplier.map((s: any) => line(`${s.supplier} (${s.orders})`, formatINR(Number(s.value))))}
            </>)}
            {sec('Receiving', <>
              {line('Receipts', d.receiving.receipts)}
              {line('Delivered', Number(d.receiving.delivered))}
              {line('Accepted into stock', Number(d.receiving.accepted))}
              {line('Rejected', Number(d.receiving.rejected))}
            </>)}
            {sec('Production', <>
              {line('Batches', d.production.batches)}
              {line('Planned kg', Number(d.production.plannedKg))}
              {line('Produced kg', Number(d.production.producedKg))}
              {line('Wastage kg', Number(d.production.wastageKg))}
              {line('Output vs plan', yieldPct == null ? 'No batches' : `${yieldPct}%`)}
            </>)}
            {sec('Quality control', <>
              {line('Approved', d.quality.approved)}
              {line('Rejected', d.quality.rejected)}
              {line('Needs review', d.quality.needsReview)}
              {line('Approval rate', passTotal ? `${Math.round((d.quality.approved / passTotal) * 100)}%` : 'No inspections')}
            </>)}
            {sec('Batch costing', d.cost.length === 0 ? <Text style={styles.muted}>No saved cost statements in this period.</Text> : d.cost.map((c: any) =>
              line(`${c.batchCode} ${c.productName}`, c.cogsPerKg == null ? 'Material prices incomplete' : `${formatINR(Number(c.cogsPerKg))}/kg${c.grossMarginPct != null ? ` · margin ${c.grossMarginPct}%` : ''}`)))}
            {sec('Sales (verified notebook rows only)', <>
              {line('Verified records', d.sales.verifiedRecords)}
              {line('Verified revenue', formatINR(Number(d.sales.verifiedRevenue)))}
              {line('Awaiting verification', d.sales.pendingVerification)}
            </>)}
            {sec('Outlets', <>
              {line('Orders', d.outlets.orders)}
              {line('Jars', Number(d.outlets.jars))}
              {line('Value', formatINR(Number(d.outlets.value)))}
            </>)}
            {sec('Finished stock now', <>
              {line('Sellable jars (QC approved, unexpired)', Number(d.stock.sellableJars))}
              {line('Expired / recalled jars', Number(d.stock.expiredOrRecalledJars))}
            </>)}
            {sec('Orders, dispatch and delivery (customer orders)', salesErr ? <Text style={styles.muted}>Not available yet: {salesErr}</Text> : sales ? <>
              {line('Orders received', sales.orders.total)}
              {line('Confirmed / rejected / cancelled', `${sales.orders.confirmed} / ${sales.orders.rejected} / ${sales.orders.cancelled}`)}
              {line('Revenue (excl. rejected/cancelled)', formatINR(Number(sales.revenue.total)))}
              {line('Avg hours confirm → dispatch', sales.dispatch.avgHoursConfirmToDispatch == null ? 'No data' : sales.dispatch.avgHoursConfirmToDispatch)}
              {line('Delivered / failed', `${sales.delivery.delivered} / ${sales.delivery.failed}`)}
              {line('On-time delivery', sales.delivery.onTimeRatePct == null ? 'No data' : `${sales.delivery.onTimeRatePct}%`)}
              {line('Taste responses / avg rating', `${sales.feedback.tasteResponses} / ${sales.feedback.avgRating == null ? 'No data' : sales.feedback.avgRating}`)}
              {sales.productSales.map((p: any) => line(`${p.productName ?? p.productId} (${p.units} units)`, formatINR(Number(p.revenue))))}
            </> : <Text style={styles.muted}>Loading…</Text>)}
            <Button title="Share as CSV" fullWidth variant="secondary" onPress={exportCsv} />
          </>
        ) : null}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  h: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream, marginBottom: 4 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, flexShrink: 1 },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.cream },
});
