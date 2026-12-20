import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';

// Material requirements for a production plan: approved recipes vs. usable raw stock and inbound POs (all server-computed).
export default function NewMrpPlannerScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [result, setResult] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(useCallback(() => {
    (async () => {
      if (!supabase) return;
      const { data: rec } = await supabase.from('new_recipes').select('product_id').eq('status', 'APPROVED');
      const ids = Array.from(new Set((rec ?? []).map((r: any) => r.product_id)));
      if (ids.length === 0) { setProducts([]); return; }
      const { data } = await supabase.from('customer_products').select('id, name').in('id', ids).order('name');
      setProducts(data ?? []);
    })();
  }, []));

  const run = async () => {
    const plan = products.map((p) => ({ productId: p.id, plannedKg: Number(qty[p.id] || 0) })).filter((x) => x.plannedKg > 0);
    if (plan.length === 0) { showToast('Enter a planned quantity (kg) for at least one product.'); return; }
    setBusy(true);
    try { setResult(await newMfgBackend.mrpPlan(plan)); }
    catch (e: any) { showToast(e?.message ?? 'Could not compute the plan.'); }
    finally { setBusy(false); }
  };

  return (
    <BurgundyCanvas>
      <TopBar title="Material Requirements" showBack avatarText="MR" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <FrostedBackdrop />
          <Text style={styles.title}>Production plan (kg)</Text>
          {products.length === 0 ? (
            <Text style={styles.muted}>No products have an approved recipe yet. Requirements can only be calculated from approved recipes.</Text>
          ) : products.map((p) => (
            <View key={p.id} style={styles.row}>
              <Text style={[styles.name, { flex: 1 }]}>{p.name}</Text>
              <TextInput value={qty[p.id] ?? ''} onChangeText={(v) => setQty((q) => ({ ...q, [p.id]: v }))} keyboardType="decimal-pad" placeholder="kg" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
            </View>
          ))}
          {products.length > 0 ? <Button title={busy ? 'Calculating…' : 'Calculate Requirements'} fullWidth disabled={busy} onPress={run} /> : null}
        </View>

        {result ? (
          <View style={styles.card}>
            <FrostedBackdrop />
            <View style={styles.row}>
              <Text style={[styles.title, { flex: 1 }]}>Requirements</Text>
              <StatusBadge label={result.allCovered ? 'Covered by stock' : 'Shortfall'} tone={result.allCovered ? 'green' : 'amber'} />
            </View>
            {(result.productsWithoutApprovedRecipe ?? []).length > 0 ? <Text style={styles.warn}>Skipped (no approved recipe): {result.productsWithoutApprovedRecipe.join(', ')}</Text> : null}
            {(result.materials ?? []).map((m: any) => (
              <View key={m.materialKey} style={styles.mat}>
                <Text style={styles.name}>{m.materialName}</Text>
                <Text style={styles.muted}>Required {m.required} {m.unit} · usable stock {m.usableStock} · inbound on order {m.inboundOnOrder}</Text>
                <Text style={[styles.muted, { color: Number(m.shortfall) > 0 ? '#F59E0B' : Burgundy.goldLight }]}>
                  {Number(m.shortfall) > 0 ? `Short by ${m.shortfall} ${m.unit}${Number(m.shortfallAfterInbound) > 0 ? ` (still ${m.shortfallAfterInbound} ${m.unit} after inbound POs)` : ' (covered if inbound POs arrive)'}` : 'Sufficient'}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 12 },
  card: { marginTop: 10, backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 10, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  title: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream },
  name: { fontFamily: Fonts.sansSemiBold, fontSize: 13, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mat: { gap: 2, paddingVertical: 4 },
  input: { width: 90, minHeight: 40, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.md, backgroundColor: Burgundy.glassInput, paddingHorizontal: 10, fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream },
});
