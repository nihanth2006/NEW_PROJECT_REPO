import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import NewBatchMaturationPanel from '@/components/manufacturer/newBatchMaturationPanel';

type Maturing = { id: string; batch_code: string; product_name: string; status: string; production_date: string; eligible_date: string; maturation_days: number };
type Stock = { id: string; batch_id: string; batch_code: string; product_id: string; size_label: string; jars_remaining: number; jars_total: number; manufactured_on: string; expiry_date: string; status: string; status_reason: string | null; customer_products: { name: string } | null };
type Alloc = { id: string; order_number: string; batch_code: string; product_name: string; size_label: string; jars: number; manufactured_on: string; expiry_date: string; created_at: string };

const daysBetween = (a: string, b: string) => Math.ceil((new Date(b).getTime() - new Date(a).getTime()) / 86400000);

/**
 * Maturation + FIFO view. FIFO (oldest manufactured first) applies ONLY among eligible, unexpired, un-recalled stock:
 * expired or recalled batches are never offered, even if they are the oldest.
 */
export default function NewPreservationManagementScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [maturing, setMaturing] = useState<Maturing[]>([]);
  const [stock, setStock] = useState<Stock[]>([]);
  const [allocs, setAllocs] = useState<Alloc[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [recallFor, setRecallFor] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    if (!supabase) return;
    setRefreshing(true);
    const [m, s, a] = await Promise.all([
      supabase.from('new_production_batches').select('id, batch_code, product_name, status, production_date, eligible_date, maturation_days').in('status', ['IN_PRODUCTION', 'MATURING', 'QC_PENDING', 'NEEDS_REVIEW']).order('eligible_date'),
      supabase.from('new_finished_batch_stock').select('id, batch_id, batch_code, product_id, size_label, jars_remaining, jars_total, manufactured_on, expiry_date, status, status_reason, customer_products(name)').order('manufactured_on').order('created_at'),
      supabase.from('new_batch_allocations').select('id, order_number, batch_code, product_name, size_label, jars, manufactured_on, expiry_date, created_at').order('created_at', { ascending: false }).limit(30),
    ]);
    const err = m.error || s.error || a.error;
    if (err) showToast(err.message);
    setMaturing((m.data ?? []) as any); setStock((s.data ?? []) as any); setAllocs((a.data ?? []) as any);
    setRefreshing(false);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const recall = async (batchId: string) => {
    const { error } = await supabase!.rpc('new_recall_batch', { p_batch_id: batchId, p_reason: reason.trim() });
    if (error) { showToast(error.message); return; }
    showToast('Batch recalled: its remaining stock can no longer be sold.');
    setRecallFor(null); setReason(''); await load();
  };

  const today = new Date().toISOString().slice(0, 10);
  const usable = (r: Stock) => r.status === 'ELIGIBLE' && r.jars_remaining > 0 && r.expiry_date > today;
  // next-to-ship = first usable row per product+size in FIFO order (stock is already sorted oldest first)
  const nextToShip = new Set<string>();
  const seen = new Set<string>();
  for (const r of stock) { const k = `${r.product_id}|${r.size_label}`; if (usable(r) && !seen.has(k)) { seen.add(k); nextToShip.add(r.id); } }

  return (
    <BurgundyCanvas>
      <TopBar title="Preservation & FIFO" showBack avatarText="PF" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <Text style={styles.h}>Maturation</Text>
        {maturing.length === 0 ? <Text style={styles.muted}>No batches are maturing. Batches appear here once production starts.</Text> : null}
        {maturing.map((b) => {
          const left = daysBetween(today, b.eligible_date);
          return (
            <View key={b.id} style={styles.card}>
              <FrostedBackdrop />
              <View style={styles.row}><Text style={[styles.code, { flex: 1 }]}>{b.batch_code} · {b.product_name}</Text>
                <StatusBadge label={left > 0 ? `${left}d to QC` : 'QC eligible'} tone={left > 0 ? 'amber' : 'green'} /></View>
              <Text style={styles.muted}>Started {b.production_date} · maturation {b.maturation_days} days · QC from {b.eligible_date}</Text>
              <Text style={styles.muted}>Stock is not sellable until maturation is recorded complete and it passes QC.</Text>
              {b.status !== 'IN_PRODUCTION' ? <NewBatchMaturationPanel batchId={b.id} onChanged={load} /> : null}
            </View>
          );
        })}

        <Text style={styles.h}>Finished stock in FIFO order</Text>
        <Text style={styles.muted}>Oldest manufactured ships first. Expired or recalled stock is never offered, even if it is the oldest.</Text>
        {stock.length === 0 ? <Text style={styles.muted}>No QC-approved stock yet.</Text> : null}
        {stock.map((r) => {
          const expired = r.expiry_date <= today || r.status === 'EXPIRED';
          const soon = !expired && daysBetween(today, r.expiry_date) <= 30;
          const blocked = r.status !== 'ELIGIBLE' || expired;
          return (
            <View key={r.id} style={styles.card}>
              <FrostedBackdrop />
              <View style={styles.row}>
                <Text style={[styles.code, { flex: 1 }]}>{r.batch_code} · {r.customer_products?.name ?? r.product_id} ({r.size_label})</Text>
                <StatusBadge label={r.status === 'RECALLED' ? 'Recalled' : expired ? 'Expired' : nextToShip.has(r.id) ? 'Next to ship' : r.jars_remaining === 0 ? 'Sold out' : 'In queue'}
                  tone={blocked ? 'red' : nextToShip.has(r.id) ? 'green' : 'grey'} />
              </View>
              <Text style={styles.muted}>{r.jars_remaining}/{r.jars_total} jars · made {r.manufactured_on} · expires {r.expiry_date}{soon ? ' (expiring within 30 days)' : ''}</Text>
              {r.status_reason ? <Text style={styles.warn}>Reason: {r.status_reason}</Text> : null}
              {r.status === 'ELIGIBLE' && !expired ? (
                recallFor === r.batch_id ? (
                  <View style={{ gap: 8 }}>
                    <TextInput value={reason} onChangeText={setReason} placeholder="Recall reason (required)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
                    <View style={styles.row}>
                      <Button title="Confirm recall" compact onPress={() => recall(r.batch_id)} />
                      <Button title="Cancel" compact variant="ghost" onPress={() => { setRecallFor(null); setReason(''); }} />
                    </View>
                  </View>
                ) : <Button title="Recall batch" compact variant="ghost" onPress={() => setRecallFor(r.batch_id)} />
              ) : null}
            </View>
          );
        })}

        <Text style={styles.h}>Recent allocations to customer orders</Text>
        {allocs.length === 0 ? <Text style={styles.muted}>No allocations yet.</Text> : null}
        {allocs.map((a) => (
          <View key={a.id} style={styles.card}>
            <FrostedBackdrop />
            <Text style={styles.code}>{a.order_number} ← {a.batch_code}</Text>
            <Text style={styles.muted}>{a.product_name} ({a.size_label}) × {a.jars} · made {a.manufactured_on} · expires {a.expiry_date}</Text>
          </View>
        ))}
        <Button title="Go to QC" variant="secondary" fullWidth onPress={() => router.push('/manufacturer/newQualityFinishedStock' as any)} />
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  h: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream, marginTop: 12 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
  input: { minHeight: 44, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.md, backgroundColor: Burgundy.glassInput, paddingHorizontal: 12, fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream },
});
