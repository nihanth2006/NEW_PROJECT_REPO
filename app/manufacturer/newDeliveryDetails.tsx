import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { supabase } from '@/lib/supabase';
import { NEW_DELIVERY_STAGE } from '@/services/newPoDeliveryStages';

export default function ManufacturerDeliveryDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ poId?: string; shipmentId?: string }>();
  const poId = params.poId ?? params.shipmentId;
  const [po, setPo] = useState<any | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !poId) { setMissing(true); return; }
    const [p, h, r] = await Promise.all([
      supabase.from('new_purchase_orders').select('*').eq('id', poId).maybeSingle(),
      supabase.from('new_purchase_order_history').select('from_status, to_status, note, created_at').eq('purchase_order_id', poId).order('created_at'),
      supabase.from('new_material_receipts').select('receipt_no, delivered_quantity, accepted_quantity, rejected_quantity, rejection_reason, received_at').eq('purchase_order_id', poId).order('received_at'),
    ]);
    if (!p.data) { setMissing(true); return; }
    setPo(p.data); setHistory(h.data ?? []); setReceipts(r.data ?? []);
  }, [poId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const st = po ? NEW_DELIVERY_STAGE[po.status] ?? { label: po.status, tone: 'grey' as const } : null;
  return (
    <BurgundyCanvas>
      <TopBar title="Delivery Details" showBack avatarText="DD" />
      <ScrollView contentContainerStyle={styles.scroll}>
        {missing ? <Text style={styles.muted}>Purchase order not found.</Text> : null}
        {po && st ? (
          <>
            <View style={styles.card}>
              <FrostedBackdrop />
              <View style={styles.row}><Text style={[styles.code, { flex: 1 }]}>{po.po_number}</Text><StatusBadge label={st.label} tone={st.tone} /></View>
              <Text style={styles.title}>{po.material_name} · {Number(po.quantity)} {po.unit}</Text>
              <Text style={styles.muted}>Supplier: {po.supplier_name}</Text>
              <Text style={styles.muted}>Deliver to: {po.delivery_location || '—'}</Text>
              <Text style={styles.muted}>Expected: {po.expected_delivery_date ?? 'not set'}</Text>
              <Text style={styles.muted}>Dispatched: {po.dispatched_at ? new Date(po.dispatched_at).toLocaleString() : 'not yet'}{po.dispatch_reference ? ` · ref ${po.dispatch_reference}` : ''}</Text>
              <Text style={styles.muted}>Received {Number(po.received_quantity)} · accepted {Number(po.accepted_quantity)} · rejected {Number(po.rejected_quantity)} {po.unit}</Text>
              <Text style={styles.warn}>Location tracking is not available; status reflects supplier updates and your receiving records.</Text>
              {['DISPATCHED', 'PARTIALLY_RECEIVED'].includes(po.status) ? (
                <Button title="Receive material" compact onPress={() => router.push('/manufacturer/newMaterialReceiving' as any)} />
              ) : null}
            </View>
            <Text style={styles.h}>Receipts</Text>
            {receipts.length === 0 ? <Text style={styles.muted}>Nothing received yet.</Text> : receipts.map((r) => (
              <View key={r.receipt_no} style={styles.card}>
                <FrostedBackdrop />
                <Text style={styles.code}>{r.receipt_no}</Text>
                <Text style={styles.muted}>{new Date(r.received_at).toLocaleString()} · delivered {Number(r.delivered_quantity)} · accepted {Number(r.accepted_quantity)} · rejected {Number(r.rejected_quantity)}</Text>
                {r.rejection_reason ? <Text style={styles.warn}>Rejected because: {r.rejection_reason}</Text> : null}
              </View>
            ))}
            <Text style={styles.h}>Status history</Text>
            {history.map((x, i) => (
              <Text key={i} style={styles.muted}>{new Date(x.created_at).toLocaleString()} · {x.from_status ?? 'created'} → {x.to_status}{x.note ? ` · ${x.note}` : ''}</Text>
            ))}
          </>
        ) : null}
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
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
});
