import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { NEW_DELIVERY_STAGE } from '@/services/newPoDeliveryStages';

export default function SupplierDeliveryDetailsScreen() {
  const params = useLocalSearchParams<{ poId?: string; shipmentId?: string }>();
  const poId = params.poId ?? params.shipmentId;
  const showToast = useAppStore((s) => s.showToast);
  const [po, setPo] = useState<any | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [receipts, setReceipts] = useState<any[]>([]);
  const [missing, setMissing] = useState(false);
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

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

  const dispatch = async () => {
    if (!po) return;
    if (ref.trim().length < 3) { showToast('Enter the vehicle, LR or courier reference.'); return; }
    setBusy(true);
    const { error } = await supabase!.rpc('new_po_update_status', { p_purchase_order_id: po.id, p_status: 'DISPATCHED', p_note: note.trim(), p_dispatch_reference: ref.trim() });
    setBusy(false);
    if (error) { showToast(error.message); return; }
    showToast('Marked as dispatched. The manufacturer can now receive it.');
    setRef(''); setNote(''); await load();
  };

  const st = po ? NEW_DELIVERY_STAGE[po.status] ?? { label: po.status, tone: 'grey' as const } : null;
  const canDispatch = po && (po.status === 'CONFIRMED' || po.status === 'PARTIALLY_RECEIVED');
  return (
    <BurgundyCanvas>
      <TopBar title="Delivery Details" showBack avatarText="DD" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {missing ? <Text style={styles.muted}>Purchase order not found.</Text> : null}
        {po && st ? (
          <>
            <View style={styles.card}>
              <FrostedBackdrop />
              <View style={styles.row}><Text style={[styles.code, { flex: 1 }]}>{po.po_number}</Text><StatusBadge label={st.label} tone={st.tone} /></View>
              <Text style={styles.title}>{po.material_name} · {Number(po.quantity)} {po.unit}</Text>
              <Text style={styles.muted}>Buyer: {po.manufacturer_name}</Text>
              <Text style={styles.muted}>Deliver to: {po.delivery_location || '—'}</Text>
              <Text style={styles.muted}>Due: {po.expected_delivery_date ?? 'not set'}</Text>
              <Text style={styles.muted}>Dispatched: {po.dispatched_at ? new Date(po.dispatched_at).toLocaleString() : 'not yet'}{po.dispatch_reference ? ` · ref ${po.dispatch_reference}` : ''}</Text>
              <Text style={styles.muted}>Received {Number(po.received_quantity)} · accepted {Number(po.accepted_quantity)} · rejected {Number(po.rejected_quantity)} {po.unit}</Text>
              <Text style={styles.warn}>Location tracking is not available; the buyer sees your dispatch update and their own receiving records.</Text>
            </View>
            {canDispatch ? (
              <View style={styles.card}>
                <FrostedBackdrop />
                <Text style={styles.title}>Mark as dispatched</Text>
                <TextInput value={ref} onChangeText={setRef} placeholder="Vehicle no. / LR no. / courier reference (required)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
                <TextInput value={note} onChangeText={setNote} placeholder="Note (optional)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
                <Button title={busy ? 'Saving…' : 'Mark dispatched'} fullWidth disabled={busy} onPress={dispatch} />
              </View>
            ) : null}
            <Text style={styles.h}>Receipts by the buyer</Text>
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
  scroll: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 18, paddingBottom: 100, gap: 10 },
  h: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream, marginTop: 10 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 8, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  title: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
  input: { minHeight: 44, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.md, backgroundColor: Burgundy.glassInput, paddingHorizontal: 12, fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream },
});
