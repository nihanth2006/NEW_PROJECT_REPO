import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import { useAppStore } from '@/store/useAppStore';
import { formatINR } from '@/utils/format';
import { listAssignedProducts, listCostInputs, NewCostInputRow, reviewCostInput, saveCostInput } from '@/services/newBusinessReadinessService';
import { NewCostBasis, NewCostKind, validateCostInput } from '@/services/newReadinessModel';

const KINDS: NewCostKind[] = ['PACKAGING', 'LABOUR', 'OTHER'];
const BASES: NewCostBasis[] = ['PER_JAR', 'PER_KG', 'PER_BATCH'];

/** Packaging / labour / other cost entry. Values start empty; every entry needs evidence and Super Admin approval before it counts. */
export default function NewProductCostInputsScreen() {
  const params = useLocalSearchParams<{ productId?: string }>();
  const showToast = useAppStore((s) => s.showToast);
  const user = useAppStore((s) => s.customerUser) as any;
  const isSuper = Boolean(user?.isSuperAdmin);
  const [products, setProducts] = useState<{ productId: string; productName: string }[]>([]);
  const [productId, setProductId] = useState<string>(params.productId ? String(params.productId) : '');
  const [rows, setRows] = useState<NewCostInputRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<NewCostKind>('PACKAGING');
  const [basis, setBasis] = useState<NewCostBasis>('PER_JAR');
  const [size, setSize] = useState('');
  const [amount, setAmount] = useState('');
  const [evidence, setEvidence] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setBusy(true); setError(null);
    try {
      if (products.length === 0) setProducts(await listAssignedProducts());
      if (productId) setRows(await listCostInputs(productId));
    } catch (e: any) { setError(e?.message ?? 'Could not load cost inputs.'); }
    finally { setBusy(false); }
  }, [productId, products.length]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useEffect(() => { if (productId) void listCostInputs(productId).then(setRows).catch((e) => setError(e?.message)); }, [productId]);

  const submit = async () => {
    const v = validateCostInput({ amount, evidence });
    if (!v.ok) { showToast(v.error); return; }
    try {
      await saveCostInput({ productId, costKind: kind, sizeLabel: size, basis, amountInr: v.amount, evidence });
      showToast('Saved as PENDING_VALIDATION. It counts only after Super Admin approval.');
      setAmount(''); setEvidence('');
      setRows(await listCostInputs(productId));
    } catch (e: any) { showToast(e?.message ?? 'Could not save.'); }
  };
  const review = async (id: string, approve: boolean) => {
    try { await reviewCostInput(id, approve, note); showToast(approve ? 'Approved.' : 'Rejected.'); setRows(await listCostInputs(productId)); }
    catch (e: any) { showToast(e?.message ?? 'Could not review.'); }
  };
  const chip = (label: string, on: boolean, onPress: () => void) => (
    <Pressable key={label} onPress={onPress} style={[styles.chip, on && styles.chipOn]}><Text style={[styles.chipTxt, on && styles.chipTxtOn]}>{label.replace('_', ' ')}</Text></Pressable>
  );

  return (
    <BurgundyCanvas>
      <TopBar title="Packaging & Labour Costs" showBack avatarText="PC" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {busy && rows.length === 0 && products.length === 0 ? <View style={styles.center}><ActivityIndicator color={Burgundy.cream} /></View> : null}
        {error ? <View style={styles.card}><FrostedBackdrop /><Text style={styles.h}>Something went wrong</Text><Text style={styles.muted}>{error}</Text><Button title="Try again" compact variant="secondary" onPress={load} /></View> : null}
        {!productId ? (
          products.length === 0 && !busy ? <EmptyState icon="cube-outline" title="No products assigned" description="Cost inputs can be entered for products assigned to your approved manufacturing unit, or by an administrator from the readiness screen." /> : (
            <View style={styles.card}><FrostedBackdrop /><Text style={styles.h}>Choose a product</Text>
              {products.map((p) => <Pressable key={p.productId} onPress={() => setProductId(p.productId)}><Text style={styles.link}>{p.productName}</Text></Pressable>)}
            </View>
          )
        ) : (
          <>
            <View style={styles.card}><FrostedBackdrop />
              <Text style={styles.h}>New value</Text>
              <Text style={styles.hint}>Leave a cost unentered if you do not know it. Estimates are not accepted: attach the invoice, quotation or payroll reference.</Text>
              <View style={styles.row}>{KINDS.map((k) => chip(k, kind === k, () => setKind(k)))}</View>
              <View style={styles.row}>{BASES.map((b) => chip(b, basis === b, () => setBasis(b)))}</View>
              <TextInput value={size} onChangeText={setSize} placeholder="Pack size (optional, e.g. 500 g)" placeholderTextColor="#6B7280" style={styles.input} />
              <TextInput value={amount} onChangeText={setAmount} placeholder="Amount in ₹ (actual)" keyboardType="decimal-pad" placeholderTextColor="#6B7280" style={styles.input} />
              <TextInput value={evidence} onChangeText={setEvidence} placeholder="Evidence reference (min 10 characters)" placeholderTextColor="#6B7280" style={styles.input} />
              <Button title="Submit for approval" onPress={submit} fullWidth />
            </View>
            <View style={styles.card}><FrostedBackdrop />
              <Text style={styles.h}>Entered values</Text>
              {isSuper ? <TextInput value={note} onChangeText={setNote} placeholder="Review note (required to reject)" placeholderTextColor="#6B7280" style={styles.input} /> : null}
              {rows.length === 0 ? <Text style={styles.muted}>No cost values have been entered for this product — nothing is assumed.</Text> : rows.map((r) => (
                <View key={r.id} style={styles.entry}>
                  <Text style={styles.val}>{r.costKind} · {r.basis.replace('_', ' ')}{r.sizeLabel ? ` · ${r.sizeLabel}` : ''} · v{r.version}</Text>
                  <Text style={styles.val}>{formatINR(r.amountInr)} — {r.status.replace('_', ' ')}</Text>
                  <Text style={styles.hint}>Evidence: {r.evidenceReference}{r.reviewNote ? ` · Note: ${r.reviewNote}` : ''}</Text>
                  {isSuper && r.status === 'PENDING_VALIDATION' ? (
                    <View style={styles.row}><Button title="Approve" compact variant="primary" onPress={() => review(r.id, true)} /><Button title="Reject" compact variant="danger" onPress={() => review(r.id, false)} /></View>
                  ) : null}
                </View>
              ))}
            </View>
          </>
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  center: { alignItems: 'center', paddingVertical: 24 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 8, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  h: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  hint: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 13, color: Burgundy.cream },
  link: { fontFamily: Fonts.sansSemiBold, fontSize: 14, color: Burgundy.cream, paddingVertical: 6 },
  input: { backgroundColor: '#fff', borderRadius: Radii.lg, paddingHorizontal: 12, paddingVertical: 10, fontFamily: Fonts.sans, fontSize: 14, color: '#111827' },
  entry: { gap: 2, paddingVertical: 6, borderTopWidth: 1, borderTopColor: Burgundy.glassBorder },
  chip: { borderRadius: 20, borderWidth: 1, borderColor: Burgundy.glassBorder, paddingHorizontal: 12, paddingVertical: 6 },
  chipOn: { backgroundColor: '#0f8a5f', borderColor: '#0f8a5f' },
  chipTxt: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.cream },
  chipTxtOn: { color: '#fff' },
});
