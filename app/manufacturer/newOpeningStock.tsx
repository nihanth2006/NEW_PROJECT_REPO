import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { listIngredients, recordOpeningStock } from '@/services/newBusinessReadinessService';
import { validateOpeningStock } from '@/services/newReadinessModel';

/** Opening raw-material stock from a physical count. Quantity and count evidence are mandatory; a price left blank stays "price missing". */
export default function NewOpeningStockScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [items, setItems] = useState<{ materialKey: string; materialName: string; unit: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState('');
  const [expiry, setExpiry] = useState('');
  const [loc, setLoc] = useState('');
  const [supplier, setSupplier] = useState('');
  const [evidence, setEvidence] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { listIngredients().then(setItems).catch((e) => setError(e?.message ?? 'Could not load ingredients.')).finally(() => setBusy(false)); }, []);
  const matches = useMemo(() => items.filter((i) => i.materialName.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8), [items, q]);
  const chosen = items.find((i) => i.materialKey === sel);

  const submit = async () => {
    const v = validateOpeningStock({ materialKey: sel, quantity: qty, unitCost: cost, evidence, expiry });
    if (!v.ok) { showToast(v.error); return; }
    setSaving(true);
    try {
      const r = await recordOpeningStock({ materialKey: sel, quantity: v.quantity, unitCost: v.unitCost, expiry: v.expiry, location: loc, evidence, supplierName: supplier });
      showToast(`Recorded as lot ${r.lotCode}${r.priced ? '' : ' (price missing)'}.`);
      setQty(''); setCost(''); setExpiry(''); setEvidence('');
    } catch (e: any) { showToast(e?.message ?? 'Could not record stock.'); }
    finally { setSaving(false); }
  };

  return (
    <BurgundyCanvas>
      <TopBar title="Opening Stock" showBack avatarText="OS" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {busy ? <View style={styles.center}><ActivityIndicator color={Burgundy.cream} /></View> : null}
        {error ? <View style={styles.card}><FrostedBackdrop /><Text style={styles.h}>Not available</Text><Text style={styles.muted}>{error}</Text><Text style={styles.hint}>Opening stock can be recorded by approved manufacturers only.</Text></View> : null}
        {!busy && !error ? (
          <View style={styles.card}><FrostedBackdrop />
            <Text style={styles.h}>Record counted stock</Text>
            <Text style={styles.hint}>Enter only physically counted stock. Leave the unit cost empty if the purchase price is not known — it is stored as missing, never as zero.</Text>
            <TextInput value={q} onChangeText={setQ} placeholder="Search ingredient" placeholderTextColor="#6B7280" style={styles.input} />
            {matches.map((i) => (
              <Pressable key={i.materialKey} onPress={() => { setSel(i.materialKey); setQ(i.materialName); }}><Text style={[styles.link, sel === i.materialKey && { textDecorationLine: 'underline' }]}>{i.materialName} ({i.unit})</Text></Pressable>
            ))}
            {chosen ? <Text style={styles.val}>Selected: {chosen.materialName} — quantity in {chosen.unit}</Text> : null}
            <TextInput value={qty} onChangeText={setQty} placeholder="Counted quantity" keyboardType="decimal-pad" placeholderTextColor="#6B7280" style={styles.input} />
            <TextInput value={cost} onChangeText={setCost} placeholder="Unit cost ₹ (optional)" keyboardType="decimal-pad" placeholderTextColor="#6B7280" style={styles.input} />
            <TextInput value={expiry} onChangeText={setExpiry} placeholder="Expiry date YYYY-MM-DD (optional)" placeholderTextColor="#6B7280" style={styles.input} />
            <TextInput value={loc} onChangeText={setLoc} placeholder="Storage location (optional)" placeholderTextColor="#6B7280" style={styles.input} />
            <TextInput value={supplier} onChangeText={setSupplier} placeholder="Supplier name (optional)" placeholderTextColor="#6B7280" style={styles.input} />
            <TextInput value={evidence} onChangeText={setEvidence} placeholder="Count evidence: sheet ref, date, counted by (min 10 chars)" placeholderTextColor="#6B7280" style={styles.input} />
            <Button title="Record opening stock" onPress={submit} loading={saving} fullWidth />
          </View>
        ) : null}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  center: { alignItems: 'center', paddingVertical: 24 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 8, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  h: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  hint: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 13, color: Burgundy.cream },
  link: { fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream, paddingVertical: 4 },
  input: { backgroundColor: '#fff', borderRadius: Radii.lg, paddingHorizontal: 12, paddingVertical: 10, fontFamily: Fonts.sans, fontSize: 14, color: '#111827' },
});
