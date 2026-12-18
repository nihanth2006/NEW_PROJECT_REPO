import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Burgundy, Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import {
  NewWorkflowStepFooter,
  NewWorkflowStepTopBanner,
} from '@/components/manufacturer/newWorkflowStepChrome';
import { useAppStore } from '@/store/useAppStore';
import { formatWeight } from '@/utils/format';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';

interface QcForm {
  taste: string;
  aroma: string;
  texture: string;
  color: string;
  ph: string;
  notes: string;
  jars: Record<string, string>;
  producedKg: string;
  wastageKg: string;
}

const EMPTY_FORM: QcForm = { taste: '', aroma: '', texture: '', color: '', ph: '', notes: '', jars: {}, producedKg: '', wastageKg: '0' };

/**
 * Step 7 — Quality check & finished stock.
 * Stock becomes sellable ONLY through new_qc_inspect(APPROVED): the server validates maturation, scores, pH and jar counts,
 * derives expiry from the batch's shelf life (never invented), and creates QC-approved finished stock + customer inventory.
 */
export default function NewQualityFinishedStockScreen() {
  const router = useRouter();
  const [batches, setBatches] = useState<any[]>([]);
  const [sizesByProduct, setSizesByProduct] = useState<Record<string, { label: string; grams: number }[]>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [forms, setForms] = useState<Record<string, QcForm>>({});
  const [workflowTick, setWorkflowTick] = useState(0);
  const showToast = useAppStore((s) => s.showToast);

  const formOf = (id: string): QcForm => forms[id] ?? EMPTY_FORM;
  const patchForm = (id: string, patch: Partial<QcForm>) =>
    setForms((prev) => ({ ...prev, [id]: { ...(prev[id] ?? EMPTY_FORM), ...patch } }));

  const loadBatches = useCallback(async () => {
    if (!supabase) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data } = await supabase.from('new_production_batches').select('*').order('created_at', { ascending: false });
    const list = data ?? [];
    setBatches(list);
    const productIds = Array.from(new Set(list.map((b: any) => b.product_id)));
    if (productIds.length > 0) {
      const { data: prods } = await supabase.from('customer_products').select('id, sizes').in('id', productIds);
      const map: Record<string, { label: string; grams: number }[]> = {};
      for (const p of prods ?? []) map[p.id] = Array.isArray(p.sizes) ? p.sizes : [];
      setSizesByProduct(map);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadBatches();
  }, [loadBatches]);

  useFocusEffect(
    useCallback(() => {
      loadBatches();
    }, [loadBatches])
  );

  const run = async (id: string, fn: () => Promise<string>) => {
    setBusyId(id);
    try {
      showToast(await fn());
      setWorkflowTick((t) => t + 1);
      await loadBatches();
    } catch (e: any) {
      showToast(e?.message || 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const handleComplete = (b: any) => {
    const f = formOf(b.id);
    const kg = Number(f.producedKg);
    if (!kg || kg <= 0) return showToast('Enter the actual produced quantity (kg).');
    return run(b.id, async () => {
      await newMfgBackend.completeProduction(b.id, kg, Number(f.wastageKg || 0));
      return `Production recorded. Maturation runs until ${b.eligible_date}.`;
    });
  };

  const handleReadyForQc = (b: any) =>
    run(b.id, async () => {
      await newMfgBackend.batchReadyForQc(b.id);
      return 'Batch moved to quality inspection.';
    });

  const handleInspect = (b: any, result: 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW') => {
    const f = formOf(b.id);
    const jarCounts: Record<string, number> = {};
    for (const [label, v] of Object.entries(f.jars)) if (v !== '' && Number(v) >= 0) jarCounts[label] = Math.floor(Number(v));
    return run(b.id, async () => {
      const res = await newMfgBackend.qcInspect(
        b.id,
        result,
        { taste: Number(f.taste), aroma: Number(f.aroma), texture: Number(f.texture), color: Number(f.color), ph: Number(f.ph) },
        f.notes,
        result === 'APPROVED' ? jarCounts : undefined
      );
      return result === 'APPROVED'
        ? `Batch ${b.batch_code} approved. ${res?.stockLines ?? 0} size line(s) released as QC-approved stock.`
        : `Batch ${b.batch_code} marked ${result === 'REJECTED' ? 'rejected' : 'needs review'}. No stock released.`;
    });
  };

  const scoreInput = (b: any, key: 'taste' | 'aroma' | 'texture' | 'color' | 'ph', label: string) => (
    <View style={styles.inputGroup} key={key}>
      <Text style={styles.inputLabel}>{label}</Text>
      <TextInput
        style={styles.input}
        placeholder={key === 'ph' ? 'e.g. 3.6' : '1-5'}
        placeholderTextColor="#6B7280"
        keyboardType="numeric"
        value={formOf(b.id)[key]}
        onChangeText={(v) => patchForm(b.id, { [key]: v } as Partial<QcForm>)}
      />
    </View>
  );

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="7. Quality Check & Finished Stock" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <NewWorkflowStepTopBanner stepNumber={7} refreshKey={workflowTick} />
        <View style={[styles.heroCard, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
          <Text style={styles.heroKicker}>QUALITY APPROVAL · STEP 7</Text>
          <Text style={styles.heroTitle}>Quality Check & Finished Stock</Text>
          <Text style={styles.heroSub}>
            Only matured batches can be inspected. Stock reaches customers only after a QC approval with real jar counts.
          </Text>
        </View>

        {batches.length === 0 && !loading ? (
          <EmptyState icon="shield-checkmark-outline" title="No production batches" description="Start production from a verified recipe to create a batch." />
        ) : (
          <View style={styles.list}>
            {batches.map((b) => {
              const st = String(b.status);
              const f = formOf(b.id);
              const matured = new Date().toISOString().slice(0, 10) >= String(b.eligible_date);
              const sizes = sizesByProduct[b.product_id] ?? [];
              const busy = busyId === b.id;
              const tone = st === 'QC_APPROVED' ? 'green' : st === 'QC_REJECTED' ? 'red' : 'amber';
              return (
                <View key={b.id} style={[styles.card, WebGlassStyle.card(20)]}>
                  <FrostedBackdrop intensity={24} variant="default" highlightOpacity={0.18} />
                  <View style={styles.topRow}>
                    <View style={styles.idWrap}>
                      <Text style={styles.batchId}>{b.batch_code}</Text>
                      <Text style={styles.dateText}>Eligible for QC: {b.eligible_date}</Text>
                    </View>
                    <StatusBadge label={st.replace(/_/g, ' ')} tone={tone as any} />
                  </View>
                  <View style={styles.details}>
                    <Text style={styles.pickleName}>{b.product_name}</Text>
                    <Text style={styles.meta}>
                      Planned {formatWeight(Number(b.planned_output_kg))}
                      {b.produced_kg != null ? ` · Produced ${formatWeight(Number(b.produced_kg))}` : ''}
                    </Text>
                  </View>

                  {st === 'IN_PRODUCTION' && (
                    <View style={styles.formSection}>
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>Produced (kg)</Text>
                        <TextInput style={styles.input} keyboardType="numeric" value={f.producedKg} onChangeText={(v) => patchForm(b.id, { producedKg: v })} />
                      </View>
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>Wastage (kg)</Text>
                        <TextInput style={styles.input} keyboardType="numeric" value={f.wastageKg} onChangeText={(v) => patchForm(b.id, { wastageKg: v })} />
                      </View>
                      <Button title={busy ? 'Saving…' : 'Record production output'} compact disabled={busy} onPress={() => handleComplete(b)} />
                    </View>
                  )}

                  {st === 'MATURING' && (
                    matured ? (
                      <Button title={busy ? 'Moving…' : 'Maturation complete → send to QC'} compact disabled={busy} onPress={() => handleReadyForQc(b)} />
                    ) : (
                      <Text style={styles.meta}>Maturing — QC unlocks on {b.eligible_date}.</Text>
                    )
                  )}

                  {(st === 'QC_PENDING' || st === 'NEEDS_REVIEW') && (
                    <View style={styles.formSection}>
                      {scoreInput(b, 'taste', 'Taste (1-5)')}
                      {scoreInput(b, 'aroma', 'Aroma (1-5)')}
                      {scoreInput(b, 'texture', 'Texture (1-5)')}
                      {scoreInput(b, 'color', 'Colour (1-5)')}
                      {scoreInput(b, 'ph', 'pH')}
                      {sizes.map((sz) => (
                        <View style={styles.inputGroup} key={sz.label}>
                          <Text style={styles.inputLabel}>Jars filled — {sz.label}</Text>
                          <TextInput
                            style={styles.input}
                            keyboardType="numeric"
                            placeholder="0"
                            placeholderTextColor="#6B7280"
                            value={f.jars[sz.label] ?? ''}
                            onChangeText={(v) => patchForm(b.id, { jars: { ...f.jars, [sz.label]: v } })}
                          />
                        </View>
                      ))}
                      <View style={styles.inputGroup}>
                        <Text style={styles.inputLabel}>Notes (required unless approving)</Text>
                        <TextInput style={styles.input} value={f.notes} onChangeText={(v) => patchForm(b.id, { notes: v })} />
                      </View>
                      <View style={styles.footerRow}>
                        <Button title="Approve" compact disabled={busy} onPress={() => handleInspect(b, 'APPROVED')} />
                        <Button title="Needs review" compact variant="secondary" disabled={busy} onPress={() => handleInspect(b, 'NEEDS_REVIEW')} />
                        <Button title="Reject" compact variant="secondary" disabled={busy} onPress={() => handleInspect(b, 'REJECTED')} />
                      </View>
                    </View>
                  )}

                  {st === 'QC_APPROVED' && (
                    <View style={styles.footerRow}>
                      <Text style={styles.releasedText}>Approved — QC-approved stock is visible to customers.</Text>
                      <Button title="View Customer Shop →" compact onPress={() => router.push('/manufacturer/newCustomerExploreStock')} />
                    </View>
                  )}
                  {st === 'QC_REJECTED' && <Text style={styles.meta}>Rejected — no stock was released.</Text>}
                </View>
              );
            })}
          </View>
        )}
        <NewWorkflowStepFooter stepNumber={7} continueLabel="Next: Customer Explore Sync" />
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 110 },
  heroCard: {
    backgroundColor: Burgundy.glassElevated,
    borderRadius: Radii.xl,
    padding: 18,
    gap: 8,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderStrong,
    marginBottom: 16,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  heroKicker: { fontFamily: Fonts.sansBold, fontSize: 10, letterSpacing: 1.1, color: Burgundy.goldLight },
  heroTitle: { fontFamily: Fonts.serif, fontSize: 22, color: Burgundy.cream },
  heroSub: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamSoft, lineHeight: 18 },
  list: { gap: 12 },
  card: {
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderBright,
    borderRadius: Radii.xl,
    padding: 16,
    gap: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  topRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  idWrap: { gap: 2 },
  batchId: { fontFamily: Fonts.sansBold, fontSize: 14, color: Burgundy.goldLight },
  dateText: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  details: { gap: 3 },
  pickleName: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream },
  meta: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.cream },
  formSection: { flexDirection: 'row', gap: 10, marginTop: 4 },
  inputGroup: { flex: 1, gap: 4 },
  inputLabel: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  input: {
    backgroundColor: Burgundy.glassInput,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    borderRadius: Radii.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    color: Burgundy.cream,
    fontFamily: Fonts.sansMedium,
    fontSize: 14,
  },
  releasedBox: { backgroundColor: 'rgba(34, 168, 96, 0.2)', padding: 10, borderRadius: Radii.md },
  releasedText: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.mintText },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: 'rgba(255, 224, 190, 0.15)',
    paddingTop: 10,
    marginTop: 4,
  },
  valLabel: { fontFamily: Fonts.sans, fontSize: 10, color: Burgundy.creamMuted },
  valText: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
});
