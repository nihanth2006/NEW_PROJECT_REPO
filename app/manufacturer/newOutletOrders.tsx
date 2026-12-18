import React, { useCallback, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';
import { formatINR } from '@/utils/format';

type Order = { id: string; order_no: string; product_name: string; size_label: string; jars: number; unit_price: number; total_amount: number; status: string; created_at: string; new_outlets: { name: string } | null; new_outlet_order_allocations: { batch_code: string; jars: number; expiry_date: string }[] };

const tone = (s: string) => (s === 'DELIVERED' ? 'green' : s === 'CANCELLED' ? 'red' : s === 'DISPATCHED' ? 'blue' : 'amber');

export default function ManufacturerOutletOrdersScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [orders, setOrders] = useState<Order[]>([]);
  const [outlets, setOutlets] = useState<{ id: string; name: string }[]>([]);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [open, setOpen] = useState(false);
  const [outletId, setOutletId] = useState('');
  const [productId, setProductId] = useState('');
  const [size, setSize] = useState('');
  const [jars, setJars] = useState('');
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!supabase) return;
    const [o, ol, p] = await Promise.all([
      supabase.from('new_outlet_orders').select('id, order_no, product_name, size_label, jars, unit_price, total_amount, status, created_at, new_outlets(name), new_outlet_order_allocations(batch_code, jars, expiry_date)').order('created_at', { ascending: false }).limit(100),
      supabase.from('new_outlets').select('id, name').eq('status', 'ACTIVE').order('name'),
      supabase.from('customer_products').select('id, name').eq('is_active', true).order('name'),
    ]);
    if (o.error) showToast(o.error.message); else setOrders((o.data ?? []) as any);
    setOutlets(ol.data ?? []); setProducts(p.data ?? []);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const act = async (id: string, status: 'DISPATCHED' | 'DELIVERED' | 'CANCELLED') => {
    try { await newMfgBackend.outletOrderStatus(id, status); showToast(`Order ${status.toLowerCase()}`); await load(); }
    catch (e: any) { showToast(e?.message ?? 'Could not update the order.'); }
  };

  const create = async () => {
    const j = parseInt(jars, 10); const pr = Number(price);
    if (!outletId || !productId || !size.trim() || !(j > 0) || !Number.isFinite(pr) || pr < 0 || price.trim() === '') {
      showToast('Choose an outlet and product, then enter size, jars and the unit price.'); return;
    }
    setBusy(true);
    try {
      await newMfgBackend.outletOrderCreate(outletId, productId, size.trim(), j, pr);
      setOpen(false); setJars(''); setPrice(''); showToast('Stock allocated (oldest eligible batch first)'); await load();
    } catch (e: any) { showToast(e?.message ?? 'Could not create the order.'); }
    finally { setBusy(false); }
  };

  const chip = (sel: boolean) => [styles.chip, sel && styles.chipSel];
  return (
    <BurgundyCanvas>
      <TopBar title="Outlet Orders" showBack avatarText="OO" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Button title="+ New Outlet Order" fullWidth onPress={() => setOpen(true)} />
        {orders.length === 0 ? (
          <View style={styles.emptyCard}>
            <FrostedBackdrop />
            <Ionicons name="clipboard-outline" size={38} color={Burgundy.creamMuted} />
            <Text style={styles.emptyTitle}>No outlet orders</Text>
            <Text style={styles.emptySub}>Allocate QC-approved stock to an outlet to create an order.</Text>
          </View>
        ) : orders.map((ord) => (
          <View key={ord.id} style={styles.card}>
            <FrostedBackdrop />
            <View style={styles.cardTop}>
              <Text style={styles.cardId}>{ord.order_no} · {ord.new_outlets?.name ?? 'Outlet'}</Text>
              <StatusBadge label={ord.status} tone={tone(ord.status) as any} />
            </View>
            <Text style={styles.productTitle}>{ord.product_name} ({ord.size_label} × {ord.jars})</Text>
            <View style={styles.metaRow}><Text style={styles.metaLabel}>Total:</Text><Text style={[styles.metaVal, { color: Burgundy.goldLight }]}>{formatINR(Number(ord.total_amount))}</Text></View>
            {ord.new_outlet_order_allocations.map((a, i) => (
              <Text key={i} style={styles.metaLabel}>Batch {a.batch_code}: {a.jars} jars · expires {a.expiry_date}</Text>
            ))}
            {ord.status === 'ALLOCATED' ? (
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
                <Button title="Dispatch" compact onPress={() => act(ord.id, 'DISPATCHED')} />
                <Button title="Cancel" compact variant="ghost" onPress={() => act(ord.id, 'CANCELLED')} />
              </View>
            ) : null}
            {ord.status === 'DISPATCHED' ? <Button title="Mark Delivered" compact onPress={() => act(ord.id, 'DELIVERED')} style={{ marginTop: 6 }} /> : null}
          </View>
        ))}

        <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
          <Pressable style={styles.backdrop} onPress={() => setOpen(false)}>
            <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
              <FrostedBackdrop variant="elevated" intensity={38} />
              <Text style={styles.modalTitle}>New Outlet Order</Text>
              {outlets.length === 0 ? <Text style={styles.emptySub}>Add an outlet first.</Text> : null}
              <ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={{ flexDirection: 'row', gap: 8 }}>
                {outlets.map((o) => <Pressable key={o.id} style={chip(outletId === o.id)} onPress={() => setOutletId(o.id)}><Text style={styles.chipText}>{o.name}</Text></Pressable>)}
              </View></ScrollView>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}><View style={{ flexDirection: 'row', gap: 8 }}>
                {products.map((o) => <Pressable key={o.id} style={chip(productId === o.id)} onPress={() => setProductId(o.id)}><Text style={styles.chipText}>{o.name}</Text></Pressable>)}
              </View></ScrollView>
              <TextInput value={size} onChangeText={setSize} placeholder="Jar size (as in stock, e.g. 500g)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={jars} onChangeText={setJars} keyboardType="number-pad" placeholder="Jars" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <TextInput value={price} onChangeText={setPrice} keyboardType="decimal-pad" placeholder="Unit price per jar (₹)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
              <Button title={busy ? 'Allocating…' : 'Allocate Stock'} fullWidth disabled={busy} onPress={create} />
            </Pressable>
          </Pressable>
        </Modal>
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  cardId: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  productTitle: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  metaLabel: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  metaVal: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.cream },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radii.md, borderWidth: 1, borderColor: Burgundy.glassBorder },
  chipSel: { backgroundColor: Burgundy.glassInput, borderColor: Burgundy.goldLight },
  chipText: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.cream },
  scroll: { paddingHorizontal: 16, paddingBottom: 100 },
  emptyCard: {
    marginTop: 20,
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.xl,
    padding: 32,
    alignItems: 'center',
    gap: 8,
    ...WebGlassStyle.card(20),
  },
  emptyTitle: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream },
  emptySub: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, textAlign: 'center' },
  card: {
    marginTop: 10,
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.lg,
    padding: 14,
    gap: 4,
    position: 'relative',
    overflow: 'hidden',
    ...WebGlassStyle.card(18),
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  shopName: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  ownerText: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.goldLight },
  addressText: { fontFamily: Fonts.sans, fontSize: 11.5, color: Burgundy.creamMuted },
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.56)', justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%',
    maxWidth: 460,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#FFFFFF',
    borderTopWidth: 2,
    borderColor: '#D97706',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 12,
    ...WebGlassStyle.elevated(28),
  },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 21, color: Burgundy.cream },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.md,
    backgroundColor: Burgundy.glassInput,
    paddingHorizontal: 12,
    fontFamily: Fonts.sans,
    fontSize: 13,
    color: Burgundy.cream,
    ...WebGlassStyle.input(14),
  },
});
