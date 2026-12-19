import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { FilterChips } from '@/components/common/FilterChips';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import { useAppStore } from '@/store/useAppStore';
import { loadReadiness } from '@/services/newBusinessReadinessService';
import {
  checklistFor, filterReadiness, NEW_READINESS_FILTERS, NewReadinessFilter, NewReadinessProduct,
} from '@/services/newReadinessModel';

const ROUTES: Record<string, string> = {
  'recipe-review': '/manufacturer/newAdminRecipeReview',
  mapping: '/manufacturer/newAdminProductMapping',
  costs: '/manufacturer/newProductCostInputs',
  'opening-stock': '/manufacturer/newOpeningStock',
};

/** Business-data readiness for all products. Read-only overview: every missing item is shown, nothing is filled in on anyone's behalf. */
export default function NewAdminBusinessReadinessScreen() {
  const router = useRouter();
  const customerUser = useAppStore((s) => s.customerUser);
  const allowed = Boolean((customerUser as any)?.isAdmin || (customerUser as any)?.isSuperAdmin);
  const [rows, setRows] = useState<NewReadinessProduct[] | null>(null);
  const [summary, setSummary] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<NewReadinessFilter>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!allowed) return;
    setBusy(true); setError(null);
    try { const r = await loadReadiness(); setRows(r.products); setSummary(r.summary); }
    catch (e: any) { setRows(null); setError(e?.message ?? 'Could not load readiness.'); }
    finally { setBusy(false); }
  }, [allowed]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const shown = useMemo(() => (rows ? filterReadiness(rows, filter, query) : []), [rows, filter, query]);
  const labelFor = (k: string) => NEW_READINESS_FILTERS.find((f) => f.key === k)?.label ?? k;

  return (
    <BurgundyCanvas>
      <TopBar title="Business Data Readiness" showBack avatarText="BD" />
      <ScrollView contentContainerStyle={styles.scroll}>
        {!allowed ? <EmptyState icon="lock-closed-outline" title="Access restricted" description="Business-data setup is available to administrators only." /> : (
          <>
            {busy && !rows ? <View style={styles.center}><ActivityIndicator color={Burgundy.cream} /><Text style={styles.muted}>Loading…</Text></View> : null}
            {error ? <View style={styles.card}><FrostedBackdrop /><Text style={styles.h}>Could not load readiness</Text><Text style={styles.muted}>{error}</Text><Button title="Try again" compact variant="secondary" onPress={load} /></View> : null}
            {rows ? (
              <>
                <View style={styles.card}><FrostedBackdrop />
                  <Text style={styles.h}>Overall</Text>
                  <View style={styles.line}><Text style={styles.muted}>Products</Text><Text style={styles.val}>{summary.products ?? rows.length}</Text></View>
                  <View style={styles.line}><Text style={styles.muted}>Shelf life validated</Text><Text style={styles.val}>{summary.shelfLifeValidated ?? 0}</Text></View>
                  <View style={styles.line}><Text style={styles.muted}>Manufacturer assigned</Text><Text style={styles.val}>{summary.manufacturerAssigned ?? 0}</Text></View>
                  <View style={styles.line}><Text style={styles.muted}>Recipe approved</Text><Text style={styles.val}>{summary.recipeApproved ?? 0}</Text></View>
                  <View style={styles.line}><Text style={styles.muted}>Ready for production</Text><Text style={styles.val}>{summary.readyForProduction ?? 0}</Text></View>
                  <Text style={styles.hint}>Production, MRP and finished-stock release stay locked for any product whose verified data is missing.</Text>
                </View>
                <TextInput value={query} onChangeText={setQuery} placeholder="Search products" placeholderTextColor="#6B7280" style={styles.input} />
                <FilterChips options={NEW_READINESS_FILTERS.map((f) => f.key)} selected={filter} onSelect={(o) => setFilter(o as NewReadinessFilter)} getLabel={labelFor} />
                <Text style={styles.muted}>{shown.length} of {rows.length} products</Text>
                {shown.length === 0 ? <EmptyState icon="search-outline" title="No products match" description="Try another filter or search." /> : null}
                {shown.map((p) => (
                  <View key={p.productId} style={styles.card}><FrostedBackdrop />
                    <Pressable onPress={() => setOpen(open === p.productId ? null : p.productId)} accessibilityRole="button">
                      <View style={styles.line}><Text style={[styles.h, { flex: 1 }]}>{p.productName}</Text><Text style={styles.val}>{p.completionPct}%</Text></View>
                      <View style={styles.barBg}><View style={[styles.barFg, { width: `${Math.max(0, Math.min(100, p.completionPct))}%` }]} /></View>
                      <Text style={styles.hint}>{p.readyForProduction ? 'Ready for production' : p.missing.length === 0 ? 'Complete' : `${p.missing.length} item(s) missing`}{p.costInputsPending > 0 ? ` · ${p.costInputsPending} cost value(s) awaiting approval` : ''}</Text>
                    </Pressable>
                    {open === p.productId ? (
                      <View style={{ gap: 6, marginTop: 6 }}>
                        {checklistFor(p).map((c) => (
                          <View key={c.key} style={styles.line}>
                            <Text style={[styles.muted, { flex: 1 }]}>{c.done ? '✓' : '✗'} {c.label}{c.detail ? ` — ${c.detail}` : ''}</Text>
                          </View>
                        ))}
                        <View style={styles.row}>
                          <Button title="Validate shelf life" compact variant="secondary" onPress={() => router.push(ROUTES['recipe-review'] as any)} />
                          <Button title="Assign manufacturer" compact variant="secondary" onPress={() => router.push(ROUTES.mapping as any)} />
                          <Button title="Cost inputs" compact variant="secondary" onPress={() => router.push({ pathname: ROUTES.costs, params: { productId: p.productId } } as any)} />
                        </View>
                      </View>
                    ) : null}
                  </View>
                ))}
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 10 },
  center: { alignItems: 'center', gap: 8, paddingVertical: 24 },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  h: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, alignItems: 'center' },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, flexShrink: 1 },
  hint: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 13, color: Burgundy.cream },
  input: { backgroundColor: '#fff', borderRadius: Radii.lg, paddingHorizontal: 12, paddingVertical: 10, fontFamily: Fonts.sans, fontSize: 14, color: '#111827' },
  barBg: { height: 6, borderRadius: 3, backgroundColor: 'rgba(0,0,0,0.12)', overflow: 'hidden', marginTop: 4 },
  barFg: { height: 6, borderRadius: 3, backgroundColor: '#0f8a5f' },
});
