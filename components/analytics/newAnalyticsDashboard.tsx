import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { FilterChips } from '@/components/common/FilterChips';
import { Button } from '@/components/common/Button';
import { EmptyState } from '@/components/common/EmptyState';
import { MiniBarChart } from '@/components/charts/MiniBarChart';
import { useAppStore } from '@/store/useAppStore';
import { NewAnalyticsView, viewToSheets } from '@/services/newAnalyticsViewModels';
import { newReportRange, newSheetsToCsv, newSheetsToXlsx } from '@/services/newReportExport';
import { newDeliverReport } from '@/services/newReportDownload';

const PRESETS = ['Daily', 'Weekly', 'Monthly', 'Last 90 days', 'This year'] as const;
type Preset = (typeof PRESETS)[number];

function rangeFor(p: Preset): { from: string; to: string } {
  if (p === 'Daily') return newReportRange('daily');
  if (p === 'Weekly') return newReportRange('weekly');
  if (p === 'Monthly') return newReportRange('monthly');
  const today = new Date();
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  if (p === 'Last 90 days') return { from: iso(new Date(end.getTime() - 89 * 86400000)), to: iso(end) };
  return { from: `${end.getUTCFullYear()}-01-01`, to: iso(end) };
}

interface Props {
  title: string;
  avatarText: string;
  filePrefix: string;
  /** false → the signed-in user may not see this dashboard (the database enforces this independently). */
  allowed: boolean;
  deniedMessage: string;
  load: (from: string, to: string) => Promise<any>;
  buildView: (data: any) => NewAnalyticsView;
  emptyTitle: string;
  emptyDescription: string;
}

/** Every number comes from a role-scoped database function; there is no sample data and no fallback values. */
export function NewAnalyticsDashboard(p: Props) {
  const showToast = useAppStore((s) => s.showToast);
  const [preset, setPreset] = useState<Preset>('Monthly');
  const [data, setData] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    if (!p.allowed) return;
    const { from, to } = rangeFor(preset);
    setBusy(true); setError(null);
    try { setData(await p.load(from, to)); }
    catch (e: any) {
      setData(null);
      const m = String(e?.message ?? '');
      setError(/failed to fetch|network|timeout/i.test(m) ? 'Could not reach the server. Check your connection and try again.' : m || 'Could not load analytics.');
    }
    finally { setBusy(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, p.allowed]);
  useEffect(() => { void run(); }, [run]);

  const view = useMemo(() => (data ? p.buildView(data) : null), [data, p]);
  const stamp = `${rangeFor(preset).from}_${rangeFor(preset).to}`;

  const exportAs = async (fmt: 'csv' | 'xlsx') => {
    if (!view) return;
    const sheets = viewToSheets(view);
    const res = fmt === 'csv'
      ? await newDeliverReport(`${p.filePrefix}_${stamp}.csv`, 'csv', '\uFEFF' + newSheetsToCsv(sheets))
      : await newDeliverReport(`${p.filePrefix}_${stamp}.xlsx`, 'xlsx', newSheetsToXlsx(sheets));
    if (!res.ok && res.error) showToast(res.error);
  };

  return (
    <BurgundyCanvas>
      <TopBar title={p.title} showBack avatarText={p.avatarText} />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {!p.allowed ? (
          <EmptyState icon="lock-closed-outline" title="Access restricted" description={p.deniedMessage} />
        ) : (
          <>
            <FilterChips options={[...PRESETS]} selected={preset} onSelect={(o) => setPreset(o as Preset)} />
            <Text style={styles.muted}>{rangeFor(preset).from} to {rangeFor(preset).to}</Text>
            {busy && !view ? <View style={styles.center}><ActivityIndicator color={Burgundy.cream} /><Text style={styles.muted}>Loading…</Text></View> : null}
            {error ? (
              <View style={styles.card}><FrostedBackdrop />
                <Text style={styles.h}>Could not load analytics</Text>
                <Text style={styles.muted}>{error}</Text>
                <Button title="Try again" compact variant="secondary" onPress={run} />
              </View>
            ) : null}
            {view && !view.hasData ? <EmptyState icon="bar-chart-outline" title={p.emptyTitle} description={p.emptyDescription} /> : null}
            {view ? (
              <>
                <View style={styles.kpiGrid}>
                  {view.kpis.map((k) => (
                    <View key={k.label} style={[styles.card, styles.kpi]}><FrostedBackdrop />
                      <Text style={styles.muted}>{k.label}</Text>
                      <Text style={[styles.kpiVal, k.value === 'No data' && styles.dim]}>{k.value}</Text>
                      {k.hint ? <Text style={styles.hint}>{k.hint}</Text> : null}
                    </View>
                  ))}
                </View>
                {view.charts.filter((c) => c.points.some((pt) => pt.value > 0)).map((c) => (
                  <View key={c.title} style={styles.card}><FrostedBackdrop />
                    <Text style={styles.h}>{c.title}</Text>
                    <MiniBarChart data={c.points.slice(0, 8).map((pt) => ({ label: pt.label.length > 9 ? `${pt.label.slice(0, 8)}…` : pt.label, value: pt.value }))} />
                    {c.points.slice(0, 8).map((pt) => (
                      <View key={pt.label} style={styles.line}><Text style={styles.muted}>{pt.label}</Text><Text style={styles.val}>{c.unit ?? ''}{pt.value}</Text></View>
                    ))}
                  </View>
                ))}
                {view.tables.map((t) => (
                  <View key={t.title} style={styles.card}><FrostedBackdrop />
                    <Text style={styles.h}>{t.title}</Text>
                    {t.rows.length === 0 ? <Text style={styles.muted}>No records in this period.</Text> : (
                      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                        <View>
                          <View style={styles.tr}>{t.headers.map((h) => <Text key={h} style={[styles.td, styles.th]}>{h}</Text>)}</View>
                          {t.rows.slice(0, 50).map((r, i) => (
                            <View key={i} style={styles.tr}>{r.map((c, j) => <Text key={j} style={styles.td}>{c === null || c === undefined ? '—' : String(c)}</Text>)}</View>
                          ))}
                        </View>
                      </ScrollView>
                    )}
                  </View>
                ))}
                <View style={styles.row}>
                  <Button title="Download CSV" compact variant="secondary" onPress={() => exportAs('csv')} />
                  <Button title="Download Excel (.xlsx)" compact variant="secondary" onPress={() => exportAs('xlsx')} />
                </View>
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
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpi: { flexGrow: 1, flexBasis: '45%', minWidth: 140 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  h: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream, marginBottom: 4 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, flexShrink: 1 },
  hint: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: Burgundy.cream },
  kpiVal: { fontFamily: Fonts.serif, fontSize: 22, color: Burgundy.cream },
  dim: { opacity: 0.6, fontSize: 16 },
  tr: { flexDirection: 'row' },
  td: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.cream, minWidth: 96, paddingVertical: 4, paddingRight: 10 },
  th: { fontFamily: Fonts.sansSemiBold, color: Burgundy.creamMuted },
});
