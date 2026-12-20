import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';
import { saveRecipeForApproval } from '@/services/newRecipeBackendService';

type Row = { name: string; qty: string; unit: string };
const UNITS = ['kg', 'g', 'l', 'ml', 'pcs'];

/** Manufacturer enters the recipe; an administrator approves it. Quantities are per 1 kg of finished pickle. */
export default function NewRecipeFormScreen() {
  const router = useRouter();
  const { productId } = useLocalSearchParams<{ productId?: string }>();
  const showToast = useAppStore((s) => s.showToast);
  const [productName, setProductName] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState<string | null>(null);
  const [shelfLife, setShelfLife] = useState('');
  const [maturation, setMaturation] = useState('');
  const [evidence, setEvidence] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<Row[]>([{ name: '', qty: '', unit: 'kg' }]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!supabase || !productId) return;
    const [p, r] = await Promise.all([
      supabase.from('customer_products').select('name').eq('id', productId).maybeSingle(),
      supabase.from('new_recipes')
        .select('status, shelf_life_days, maturation_days, process_notes, rejection_reason, revision, evidence_reference, new_recipe_ingredients(material_name, quantity_per_kg, unit)')
        .eq('product_id', productId).neq('status', 'ARCHIVED').order('revision', { ascending: false }).limit(1),
    ]);
    setProductName(p.data?.name ?? '');
    const cur: any = r.data?.[0];
    if (cur) {
      setStatus(cur.status); setReviewNote(cur.rejection_reason ?? null);
      setShelfLife(cur.shelf_life_days == null ? '' : String(cur.shelf_life_days)); setMaturation(cur.maturation_days == null ? '' : String(cur.maturation_days)); setEvidence(cur.evidence_reference ?? ''); setNotes(cur.process_notes ?? '');
      setRows((cur.new_recipe_ingredients ?? []).map((i: any) => ({ name: i.material_name, qty: String(Number(i.quantity_per_kg)), unit: i.unit })));
    }
  }, [productId]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const locked = status === 'SUBMITTED';
  const setRow = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)));

  const save = async (submit: boolean) => {
    // Blank stays blank: an unknown shelf life or maturation is never turned into a number.
    const shelf = shelfLife.trim() === '' ? null : parseInt(shelfLife, 10); const mat = maturation.trim() === '' ? null : parseInt(maturation, 10);
    const ingredients = rows.filter((r) => r.name.trim() || r.qty.trim()).map((r) => ({ materialName: r.name.trim(), quantityPerKg: Number(r.qty), unit: r.unit }));
    if (!productId) { showToast('Choose a product first.'); return; }
    if (shelf !== null && !(shelf > 0)) { showToast('Shelf life must be a whole number of days above 0.'); return; }
    if (mat !== null && (Number.isNaN(mat) || mat < 0)) { showToast('Maturation days must be 0 or more.'); return; }
    if (submit && (shelf === null || mat === null)) { showToast('Shelf life and maturation must both be validated values before you can submit. Save as a draft until you have them.'); return; }
    if (submit && evidence.trim().length < 10) { showToast('Add the evidence reference (lab report, specification or trial record) for these values.'); return; }
    if (ingredients.length === 0 || ingredients.some((i) => !i.materialName || !(i.quantityPerKg > 0))) { showToast('Every ingredient needs a name and a quantity above 0.'); return; }
    setBusy(true);
    try {
      await saveRecipeForApproval({ productId, shelfLifeDays: shelf, maturationDays: mat, processNotes: notes.trim(), ingredients, submit, evidenceReference: evidence.trim() });
      showToast(submit ? 'Recipe submitted for admin approval.' : 'Draft saved.');
      if (submit) router.back(); else await load();
    } catch (e: any) { showToast(e?.message ?? 'Could not save the recipe.'); }
    finally { setBusy(false); }
  };

  return (
    <BurgundyCanvas>
      <TopBar title="Recipe" showBack avatarText="RC" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <FrostedBackdrop />
          <View style={styles.row}><Text style={[styles.title, { flex: 1 }]}>{productName || 'Product'}</Text>
            {status ? <StatusBadge label={status === 'SUBMITTED' ? 'Pending approval' : status.charAt(0) + status.slice(1).toLowerCase()} tone={status === 'APPROVED' ? 'green' : status === 'REJECTED' ? 'red' : 'amber'} /> : null}</View>
          {status === 'APPROVED' ? <Text style={styles.muted}>This recipe is approved. Saving changes creates a new draft; the approved recipe stays in use until the new one is approved.</Text> : null}
          {status === 'REJECTED' && reviewNote ? <Text style={styles.warn}>Rejected: {reviewNote}</Text> : null}
          {locked ? <Text style={styles.muted}>Under admin review. You can edit it after the review.</Text> : null}
          <Text style={styles.muted}>Shelf life and maturation must come from validated evidence. Leave them blank until you have it: a blank value is kept as PENDING VALIDATION and the recipe cannot be submitted.</Text>
          <Text style={styles.label}>Shelf life (days)</Text>
          <TextInput editable={!locked} value={shelfLife} onChangeText={setShelfLife} keyboardType="number-pad" placeholder="e.g. 365" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
          <Text style={styles.label}>Maturation before QC (days)</Text>
          <TextInput editable={!locked} value={maturation} onChangeText={setMaturation} keyboardType="number-pad" placeholder="Validated days (0 only if validated as none)" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
          <Text style={styles.label}>Evidence reference for these values</Text>
          <TextInput editable={!locked} value={evidence} onChangeText={setEvidence} placeholder="e.g. Lab report no., specification title, trial record" placeholderTextColor={Burgundy.creamMuted} style={styles.input} />
          <Text style={styles.label}>Process notes</Text>
          <TextInput editable={!locked} value={notes} onChangeText={setNotes} multiline placeholder="Preparation and preservation steps" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { minHeight: 90, textAlignVertical: 'top', paddingTop: 10 }]} />
        </View>

        <View style={styles.card}>
          <FrostedBackdrop />
          <Text style={styles.title}>Ingredients per 1 kg of finished pickle</Text>
          {rows.map((r, i) => (
            <View key={i} style={{ gap: 6 }}>
              <View style={styles.row}>
                <TextInput editable={!locked} value={r.name} onChangeText={(v) => setRow(i, { name: v })} placeholder="Material name" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { flex: 1 }]} />
                <TextInput editable={!locked} value={r.qty} onChangeText={(v) => setRow(i, { qty: v })} keyboardType="decimal-pad" placeholder="Qty" placeholderTextColor={Burgundy.creamMuted} style={[styles.input, { width: 84 }]} />
              </View>
              <View style={styles.row}>
                {UNITS.map((u) => <Button key={u} title={u} compact variant={r.unit === u ? 'primary' : 'secondary'} disabled={locked} onPress={() => setRow(i, { unit: u })} />)}
                {rows.length > 1 && !locked ? <Button title="Remove" compact variant="ghost" onPress={() => setRows((rs) => rs.filter((_, k) => k !== i))} /> : null}
              </View>
            </View>
          ))}
          {!locked ? <Button title="+ Add ingredient" compact variant="secondary" onPress={() => setRows((rs) => [...rs, { name: '', qty: '', unit: 'kg' }])} /> : null}
          <Text style={styles.muted}>Use the same material names you buy, so stock checks can match them to your raw material lots.</Text>
        </View>

        {!locked ? (
          <View style={{ gap: 8 }}>
            <Button title={busy ? 'Saving…' : 'Save draft'} fullWidth variant="secondary" disabled={busy} onPress={() => save(false)} />
            <Button title={busy ? 'Submitting…' : 'Submit for admin approval'} fullWidth disabled={busy} onPress={() => save(true)} />
          </View>
        ) : null}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 12 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 8, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  title: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream },
  label: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.goldLight },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#F59E0B' },
  input: { minHeight: 44, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.md, backgroundColor: Burgundy.glassInput, paddingHorizontal: 12, fontFamily: Fonts.sans, fontSize: 13, color: Burgundy.cream },
});
