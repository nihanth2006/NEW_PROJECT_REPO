import React, { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { NEW_DELIVERY_STAGE, type NewPoDeliveryRow } from '@/services/newPoDeliveryStages';


export default function ManufacturerDeliveriesScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<NewPoDeliveryRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    setRefreshing(true);
    const { data, error } = await supabase
      .from('new_purchase_orders')
      .select('id, po_number, supplier_name, material_name, quantity, unit, status, expected_delivery_date, dispatch_reference, dispatched_at, received_quantity, accepted_quantity, rejected_quantity')
      .in('status', ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED'])
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) showToast(error.message); else setRows((data ?? []) as any);
    setRefreshing(false);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const today = new Date().toISOString().slice(0, 10);
  const inbound = rows.filter((r) => ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED'].includes(r.status));
  const done = rows.filter((r) => !inbound.includes(r));
  const card = (r: NewPoDeliveryRow) => {
    const st = NEW_DELIVERY_STAGE[r.status] ?? { label: r.status, tone: 'grey' as const };
    const late = r.expected_delivery_date && r.expected_delivery_date < today && inbound.includes(r);
    return (
      <View key={r.id} style={styles.card}>
        <FrostedBackdrop />
        <View style={styles.row}><Text style={[styles.code, { flex: 1 }]}>{r.po_number} · {r.supplier_name}</Text><StatusBadge label={st.label} tone={st.tone} /></View>
        <Text style={styles.title}>{r.material_name} · {Number(r.quantity)} {r.unit}</Text>
        <Text style={styles.muted}>
          {r.expected_delivery_date ? `Expected ${r.expected_delivery_date}` : 'No expected date'}{late ? ' · overdue' : ''}
          {r.dispatch_reference ? ` · ref ${r.dispatch_reference}` : ''}
        </Text>
        {Number(r.received_quantity) > 0 ? <Text style={styles.muted}>Received {Number(r.received_quantity)} · accepted {Number(r.accepted_quantity)} · rejected {Number(r.rejected_quantity)} {r.unit}</Text> : null}
        <Button title="Details" compact variant="secondary" onPress={() => router.push({ pathname: '/manufacturer/newDeliveryDetails', params: { poId: r.id } } as any)} />
      </View>
    );
  };

  return (
    <BurgundyCanvas>
      <TopBar title="Deliveries" showBack avatarText="DL" />
      <ScrollView contentContainerStyle={styles.scroll} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} />}>
        <Text style={styles.muted}>Status comes from the supplier's dispatch update and your receiving records. Live GPS tracking is not available.</Text>
        <Text style={styles.h}>Inbound</Text>
        {inbound.length === 0 ? <Text style={styles.muted}>Nothing inbound.</Text> : inbound.map(card)}
        <Text style={styles.h}>Completed</Text>
        {done.length === 0 ? <Text style={styles.muted}>No completed deliveries yet.</Text> : done.map(card)}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  h: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream, marginTop: 10 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  title: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
});
