import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Burgundy, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { NEW_DELIVERY_STAGE, type NewPoDeliveryRow } from '@/services/newPoDeliveryStages';

type Row = NewPoDeliveryRow & { manufacturer_name: string };

/** Supplier view of purchase-order deliveries. Status comes from the order lifecycle; there is no GPS tracking. */
export default function SupplierDeliveriesScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<Row[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    setRefreshing(true);
    const { data, error } = await supabase
      .from('new_purchase_orders')
      .select('id, po_number, supplier_name, manufacturer_name, material_name, quantity, unit, status, expected_delivery_date, dispatch_reference, dispatched_at, received_quantity, accepted_quantity, rejected_quantity')
      .in('status', ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'])
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) showToast(error.message); else setRows((data ?? []) as any);
    setRefreshing(false);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const today = new Date().toISOString().slice(0, 10);
  const toDispatch = rows.filter((r) => r.status === 'CONFIRMED' || r.status === 'PARTIALLY_RECEIVED');
  const inTransit = rows.filter((r) => r.status === 'DISPATCHED');
  const done = rows.filter((r) => r.status === 'RECEIVED' || r.status === 'CLOSED');

  const card = (r: Row) => {
    const st = NEW_DELIVERY_STAGE[r.status] ?? { label: r.status, tone: 'grey' as const };
    const late = r.expected_delivery_date && r.expected_delivery_date < today && r.status !== 'RECEIVED' && r.status !== 'CLOSED';
    return (
      <View key={r.id} style={styles.card}>
        <FrostedBackdrop />
        <View style={styles.row}><Text style={[styles.code, { flex: 1 }]}>{r.po_number} · {r.manufacturer_name}</Text><StatusBadge label={st.label} tone={st.tone} /></View>
        <Text style={styles.title}>{r.material_name} · {Number(r.quantity)} {r.unit}</Text>
        <Text style={styles.muted}>{r.expected_delivery_date ? `Due ${r.expected_delivery_date}` : 'No due date'}{late ? ' · overdue' : ''}{r.dispatch_reference ? ` · ref ${r.dispatch_reference}` : ''}</Text>
        <Button title={r.status === 'CONFIRMED' || r.status === 'PARTIALLY_RECEIVED' ? 'Dispatch / details' : 'Details'} compact variant="secondary"
          onPress={() => router.push({ pathname: '/supplier/newDeliveryDetails', params: { poId: r.id } } as any)} />
      </View>
    );
  };
  const group = (title: string, list: Row[], empty: string) => (
    <>
      <Text style={styles.h}>{title} ({list.length})</Text>
      {list.length === 0 ? <Text style={styles.muted}>{empty}</Text> : list.map(card)}
    </>
  );

  return (
    <BurgundyCanvas>
      <TopBar title="Deliveries" avatarText="DL" />
      <ScrollView contentContainerStyle={styles.scroll} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <Text style={styles.muted}>Mark an order as dispatched with a vehicle, LR or courier reference. Live GPS tracking is not available.</Text>
        {group('Ready to dispatch', toDispatch, 'Nothing waiting for dispatch.')}
        {group('In transit', inTransit, 'Nothing in transit.')}
        {group('Completed', done, 'No completed deliveries yet.')}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116, gap: 10 },
  h: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream, marginTop: 10 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  title: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
});
