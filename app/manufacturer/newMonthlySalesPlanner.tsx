import React, { useCallback, useMemo, useState } from 'react';
import { Image } from 'expo-image';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { buildMonthlySalesPlannerReport } from '@/services/newMonthlySalesPlannerService';
import { formatINR } from '@/utils/format';
import {
  failedForecastSources,
  loadManufacturerForecastInputs,
  type ManufacturerForecastInputs,
} from '@/services/newManufacturerForecastInputService';
import { SOURCE_ERROR_LABEL } from '@/services/newSupabaseErrorKind';

export default function NewMonthlySalesPlannerScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  // Inputs come from the authoritative new_* tables; no store mock data is read here.
  const [inputs, setInputs] = useState<ManufacturerForecastInputs | null>(null);
  const [inputsLoading, setInputsLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [horizonMonths, setHorizonMonths] = useState<number>(4);
  const [selectedProductSummary, setSelectedProductSummary] = useState<any | null>(null);
  const [showDirectoryModal, setShowDirectoryModal] = useState(false);

  const loadAll = useCallback(async () => {
    setInputsLoading(true);
    try {
      setInputs(await loadManufacturerForecastInputs());
      setLoadError(null);
    } catch (e: any) {
      setLoadError(e?.message ?? 'Could not load planner data.');
    } finally {
      setInputsLoading(false);
    }
  }, []);
  useFocusEffect(useCallback(() => { void loadAll(); }, [loadAll]));

  const failedSources = inputs ? failedForecastSources(inputs) : [];
  const inputsReady = inputs !== null && failedSources.length === 0;

  const plannerReport = useMemo(
    () =>
      inputsReady && inputs
        ? buildMonthlySalesPlannerReport({
            digitizedNotebooks: inputs.verifiedSales.ok ? inputs.verifiedSales.data : [],
            customerOrders: inputs.orders.ok ? inputs.orders.data : [],
            customerProducts: inputs.products.ok ? inputs.products.data : [],
            horizonMonths,
          })
        : null,
    [inputsReady, inputs, horizonMonths]
  );

  const handlePlanProduction = (pickleName: string, recommendedKg: number) => {
    if (!(recommendedKg > 0)) {
      showToast(`No recommended quantity for ${pickleName} in the verified sales data.`);
      return;
    }
    const recipes = inputs?.recipes.ok ? inputs.recipes.data : [];
    const recipe = recipes.find(
      (r) => r.productName.toLowerCase() === pickleName.toLowerCase() && r.approvalStatus === 'Approved'
    );

    if (!recipe) {
      showToast(`No Approved recipe found for ${pickleName}. Please approve a recipe first.`);
      return;
    }

    // Recommendation is shown, not carried into a batch automatically; the quantity is entered at start.
    showToast(`Recommended ${recommendedKg} kg of ${pickleName}. Enter it when starting production.`);
    router.push('/manufacturer/newProductionManagement' as any);
  };

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="Monthly Sales & Production Planner" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        {plannerReport ? (<>
        {/* HERO BANNER CARD */}
        <View style={[styles.heroCard, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={28} variant="elevated" highlightOpacity={0.24} />
          <View style={styles.heroRow}>
            <Image
              source={{ uri: '/assets/picklepro/hero-jar.jpg' }}
              style={styles.heroJarImg}
              contentFit="cover"
            />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.heroTitle}>Monthly Sales & Production Planner</Text>
              <Text style={styles.heroSub}>
                Discover your best-selling pickles and plan what to manufacture in the coming months using historical sales.
              </Text>
            </View>
          </View>

          {/* 4 METRIC TILES */}
          <View style={styles.metricsGrid}>
            <View style={styles.metricTile}>
              <Ionicons name="bar-chart-outline" size={16} color={Burgundy.goldLight} />
              <Text style={styles.metricLbl}>Total Sales</Text>
              <Text style={styles.metricVal}>
                {plannerReport?.totalHistoricalSalesKg.toLocaleString('en-IN') ?? '—'} kg
              </Text>
            </View>
            <View style={styles.metricTile}>
              <Ionicons name="trophy-outline" size={16} color={Burgundy.goldLight} />
              <Text style={styles.metricLbl}>Best-Selling</Text>
              <Text style={styles.metricVal} numberOfLines={1}>
                {plannerReport?.bestSellingPickleName || '—'}
              </Text>
            </View>
            <View style={styles.metricTile}>
              <Ionicons name="calendar-outline" size={16} color={Burgundy.goldLight} />
              <Text style={styles.metricLbl}>Highest-Demand</Text>
              <Text style={styles.metricVal} numberOfLines={1}>{plannerReport?.highestDemandMonthLabel || '—'}</Text>
            </View>
            <View style={styles.metricTile}>
              <Ionicons name="cube-outline" size={16} color={Burgundy.goldLight} />
              <Text style={styles.metricLbl}>Products Analyzed</Text>
              <Text style={styles.metricVal}>{plannerReport?.productsAnalyzedCount ?? '—'}</Text>
            </View>
          </View>
        </View>

        {/* FORECAST PERIOD SELECTOR */}
        <View style={[styles.periodBox, WebGlassStyle.card(20)]}>
          <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
          <View style={styles.periodRow}>
            <Text style={styles.periodLabel}>Forecast Period:</Text>
            <View style={styles.periodPillsGroup}>
              {[1, 2, 3, 4].map((h) => {
                const active = horizonMonths === h;
                return (
                  <Pressable
                    key={h}
                    onPress={() => setHorizonMonths(h)}
                    style={[styles.periodPill, active && styles.periodPillActive]}
                  >
                    <Text style={[styles.periodPillText, active && styles.periodPillTextActive]}>
                      {h} {h === 1 ? 'Month' : 'Months'}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>

        {/* SECTION TITLE */}
        <View style={styles.secTitleRow}>
          <Ionicons name="flag-outline" size={18} color={Burgundy.goldLight} />
          <Text style={styles.secTitleText}>Month-Wise Production Recommendations</Text>
        </View>

        {/* MONTHLY RECOMMENDATION CARDS */}
        <View style={styles.list}>
          {plannerReport?.monthlyRecommendations.map((rec) => {
            const topPickle = rec.topPickles[0];
            const parts = rec.monthLabel.split(' ');
            const monthAbbr = parts[0] ? parts[0].substring(0, 3).toUpperCase() : '—';
            const yearStr = parts[1] ?? '';
            if (!topPickle) {
              return (
                <View key={rec.monthKey} style={[styles.recCard, WebGlassStyle.card(20)]}>
                  <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                  <Text style={styles.salesMeta}>No verified sales history supports a recommendation for {rec.monthLabel}.</Text>
                </View>
              );
            }

            return (
              <Pressable
                key={rec.monthKey}
                onPress={() => {
                  const summary = plannerReport?.productSummaries.find(
                    (p) => p.productName.toLowerCase() === topPickle.productName.toLowerCase()
                  );
                  if (summary) setSelectedProductSummary(summary);
                }}
                style={({ pressed }) => [styles.recCard, WebGlassStyle.card(20), pressed && styles.pressed]}
              >
                <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                
                <View style={styles.recCardInner}>
                  {/* Left Calendar Block */}
                  <View style={styles.calBlock}>
                    <Ionicons name="calendar" size={16} color={Burgundy.goldLight} />
                    <Text style={styles.calMonth}>{monthAbbr}</Text>
                    <Text style={styles.calYear}>{yearStr}</Text>
                  </View>

                  {/* Thumbnail */}
                  <Image
                    source={{
                      uri: topPickle.productName.toLowerCase().includes('garlic')
                        ? '/assets/picklepro/allam-avakaya.png'
                        : topPickle.productName.toLowerCase().includes('lemon')
                        ? '/assets/picklepro/classic-lemon.png'
                        : '/assets/picklepro/gongura.png',
                    }}
                    style={styles.pickleThumb}
                    contentFit="cover"
                  />

                  {/* Content */}
                  <View style={styles.recInfo}>
                    <View style={styles.recNameRow}>
                      <Text style={styles.recPickleName} numberOfLines={1}>{topPickle.productName}</Text>
                      <View style={styles.demandBadge}>
                        <Ionicons name="stats-chart" size={10} color="#059669" />
                        <Text style={styles.demandBadgeText}>{topPickle.demandLevel}</Text>
                      </View>
                    </View>
                    <Text style={styles.salesMeta}>
                      Historical {parts[0] || 'Monthly'} sales: <Text style={{ color: Burgundy.cream }}>{topPickle.totalKg} kg</Text>
                    </Text>
                    <Text style={styles.recText} numberOfLines={2}>
                      <Text style={{ fontFamily: Fonts.sansBold, color: Burgundy.goldLight }}>Recommendation: </Text>
                      Prioritize {topPickle.productName} production for {parts[0] || 'this month'} based on strong demand.
                    </Text>
                  </View>

                  {/* Chevron */}
                  <Ionicons name="chevron-forward" size={18} color={Burgundy.goldLight} />
                </View>
              </Pressable>
            );
          })}
        </View>

        {/* VIEW ALL PRODUCTS BOTTOM BAR */}
        <Pressable
          onPress={() => setShowDirectoryModal(true)}
          style={({ pressed }) => [styles.viewAllBar, WebGlassStyle.card(20), pressed && styles.pressed]}
        >
          <FrostedBackdrop intensity={24} variant="default" highlightOpacity={0.22} />
          <Ionicons name="bar-chart-outline" size={18} color={Burgundy.goldLight} />
          <Text style={styles.viewAllText}>View All Products – Monthly Sales Analysis</Text>
          <Ionicons name="chevron-forward" size={18} color={Burgundy.goldLight} />
        </Pressable>

        {/* PRODUCT ANALYSIS MODAL */}
        <Modal
          visible={Boolean(selectedProductSummary)}
          transparent
          animationType="slide"
          onRequestClose={() => setSelectedProductSummary(null)}
        >
          <Pressable style={styles.backdrop} onPress={() => setSelectedProductSummary(null)}>
            <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
              <FrostedBackdrop variant="elevated" intensity={38} />
              {selectedProductSummary ? (
                <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 14 }}>
                  <View style={styles.modalHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.modalKicker}>PICKLE DEMAND & SALES PROFILE</Text>
                      <Text style={styles.modalTitle}>{selectedProductSummary.productName}</Text>
                      <Text style={styles.modalSub}>Category: {selectedProductSummary.category}</Text>
                    </View>
                    <Pressable onPress={() => setSelectedProductSummary(null)} style={styles.closeBtn}>
                      <Ionicons name="close" size={20} color="#1F2937" />
                    </Pressable>
                  </View>

                  <View style={styles.modalMetricsGrid}>
                    <View style={styles.modalMetricTile}>
                      <Text style={styles.modalMKey}>Total Quantity Sold</Text>
                      <Text style={styles.modalMVal}>{selectedProductSummary.totalKg.toLocaleString('en-IN')} kg</Text>
                    </View>
                    <View style={styles.modalMetricTile}>
                      <Text style={styles.modalMKey}>Total Sales Revenue</Text>
                      <Text style={[styles.modalMVal, { color: Burgundy.goldLight }]}>
                        {formatINR(selectedProductSummary.totalInr)}
                      </Text>
                    </View>
                    <View style={styles.modalMetricTile}>
                      <Text style={styles.modalMKey}>Peak Month</Text>
                      <Text style={styles.modalMVal}>{selectedProductSummary.bestMonth}</Text>
                    </View>
                  </View>

                  <SectionTitle title="Month-Wise Sales Breakdown (kg)" />
                  <View style={styles.monthBreakdownBox}>
                    {Object.entries(selectedProductSummary.monthlySalesMap).map(([mNum, kgVal]: [string, any]) => {
                      const monthNamesList = [
                        'January', 'February', 'March', 'April', 'May', 'June',
                        'July', 'August', 'September', 'October', 'November', 'December'
                      ];
                      const mName = monthNamesList[Number(mNum) - 1];
                      return (
                        <View key={mNum} style={styles.modalMonthRow}>
                          <Text style={styles.modalMonthName}>{mName}</Text>
                          <View style={styles.modalBarContainer}>
                            <View
                              style={[
                                styles.modalBarFill,
                                {
                                  width: `${Math.min(100, Math.max(8, (Number(kgVal) / (selectedProductSummary.totalKg || 1)) * 350))}%`,
                                },
                              ]}
                            />
                            <Text style={styles.modalBarVal}>{Number(kgVal).toLocaleString('en-IN')} kg</Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>

                  <Button
                    title="Plan Production for This Pickle"
                    fullWidth
                    onPress={() => {
                      const name = selectedProductSummary.productName;
                      const kg = Math.round(selectedProductSummary.totalKg / 4);
                      setSelectedProductSummary(null);
                      handlePlanProduction(name, kg);
                    }}
                  />
                </ScrollView>
              ) : null}
            </Pressable>
          </Pressable>
        </Modal>

        {/* VIEW ALL PRODUCTS DIRECTORY MODAL */}
        <Modal
          visible={showDirectoryModal}
          transparent
          animationType="slide"
          onRequestClose={() => setShowDirectoryModal(false)}
        >
          <Pressable style={styles.backdrop} onPress={() => setShowDirectoryModal(false)}>
            <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
              <FrostedBackdrop variant="elevated" intensity={38} />
              <View style={styles.modalHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalKicker}>ALL PRODUCTS</Text>
                  <Text style={styles.modalTitle}>Monthly Sales Directory</Text>
                  <Text style={styles.modalSub}>Select any pickle to inspect historical monthly sales</Text>
                </View>
                <Pressable onPress={() => setShowDirectoryModal(false)} style={styles.closeBtn}>
                  <Ionicons name="close" size={20} color="#1F2937" />
                </Pressable>
              </View>

              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 8, maxHeight: 400 }}>
                {plannerReport?.productSummaries.map((ps) => (
                  <Pressable
                    key={ps.productId}
                    onPress={() => {
                      setShowDirectoryModal(false);
                      setSelectedProductSummary(ps);
                    }}
                    style={[styles.dirCard, WebGlassStyle.card(16)]}
                  >
                    <FrostedBackdrop intensity={18} variant="default" highlightOpacity={0.16} />
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text style={styles.dirTitle}>{ps.productName}</Text>
                        <Text style={styles.dirMeta}>Total: {ps.totalKg.toLocaleString('en-IN')} kg · Peak: {ps.bestMonth}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={Burgundy.goldLight} />
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>
        </>) : (
          <View style={[styles.periodBox, WebGlassStyle.card(20)]}>
            <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
            {inputsLoading || inputs === null ? (
              <Text style={styles.periodLabel}>Loading verified sales data…</Text>
            ) : (
              <>
                <Text style={styles.periodLabel}>Planner not calculated: these data sources could not be read. No quantities have been estimated in their place.</Text>
                {failedSources.map((err) => (
                  <Text key={err.source} style={styles.periodLabel}>{err.source} — {SOURCE_ERROR_LABEL[err.kind]}{err.message ? ` (${err.message})` : ''}</Text>
                ))}
              </>
            )}
            {loadError ? <Text style={styles.periodLabel}>{loadError}</Text> : null}
          </View>
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116, gap: 14 },
  heroCard: {
    backgroundColor: Burgundy.glassElevated,
    borderWidth: 1.5,
    borderColor: Burgundy.gold,
    borderRadius: Radii.xl,
    padding: 16,
    gap: 12,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroJarImg: { width: 64, height: 64, borderRadius: 16, borderWidth: 1, borderColor: Burgundy.gold },
  heroTitle: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream },
  heroSub: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamSoft, lineHeight: 16 },
  metricsGrid: { flexDirection: 'row', gap: 6, marginTop: 4 },
  metricTile: {
    flex: 1,
    backgroundColor: Burgundy.glassDark,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    padding: 8,
    alignItems: 'center',
    gap: 2,
  },
  metricLbl: { fontFamily: Fonts.sansBold, fontSize: 9, color: Burgundy.creamMuted, textAlign: 'center' },
  metricVal: { fontFamily: Fonts.sansBold, fontSize: 12, color: Burgundy.cream, textAlign: 'center' },
  periodBox: {
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderBright,
    borderRadius: Radii.xl,
    padding: 14,
    overflow: 'hidden',
    position: 'relative',
  },
  periodRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  periodLabel: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.cream },
  periodPillsGroup: { flexDirection: 'row', gap: 4 },
  periodPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    backgroundColor: Burgundy.glassDark,
  },
  periodPillActive: {
    backgroundColor: '#059669',
    borderColor: '#047857',
  },
  periodPillText: { fontFamily: Fonts.sansSemiBold, fontSize: 10, color: Burgundy.creamSoft },
  periodPillTextActive: { color: '#FFFFFF', fontFamily: Fonts.sansBold },
  secTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, marginBottom: 2 },
  secTitleText: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream },
  list: { gap: 10 },
  recCard: {
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderBright,
    borderRadius: Radii.xl,
    padding: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  pressed: { opacity: 0.9 },
  recCardInner: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  calBlock: {
    width: 52,
    height: 58,
    backgroundColor: Burgundy.glassDark,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: Burgundy.gold,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  calMonth: { fontFamily: Fonts.sansBold, fontSize: 11, color: Burgundy.goldLight, letterSpacing: 0.5 },
  calYear: { fontFamily: Fonts.sans, fontSize: 10, color: Burgundy.creamMuted },
  pickleThumb: { width: 50, height: 50, borderRadius: 10, borderWidth: 1, borderColor: Burgundy.glassBorder },
  recInfo: { flex: 1, gap: 3 },
  recNameRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  recPickleName: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream, flex: 1 },
  demandBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: Radii.pill,
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  demandBadgeText: { fontFamily: Fonts.sansBold, fontSize: 9, color: '#065F46' },
  salesMeta: { fontFamily: Fonts.sans, fontSize: 10, color: Burgundy.creamMuted },
  recText: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamSoft, lineHeight: 15 },
  viewAllBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Burgundy.glassElevated,
    borderWidth: 1.5,
    borderColor: Burgundy.gold,
    borderRadius: Radii.xl,
    padding: 16,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  viewAllText: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.cream, flex: 1, marginLeft: 10 },
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.52)', justifyContent: 'flex-end', alignItems: 'center' },
  sheet: {
    width: '100%',
    maxWidth: 460,
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: '#FFFDF7',
    borderTopWidth: 1.5,
    borderColor: '#E5E7EB',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    gap: 14,
    maxHeight: '90%',
    ...Shadows.floating,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  modalKicker: { fontFamily: Fonts.sansBold, fontSize: 10, letterSpacing: 0.8, color: Burgundy.goldLight },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 20, color: Burgundy.cream, marginTop: 2 },
  modalSub: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: Burgundy.glassDark,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalMetricsGrid: { flexDirection: 'row', gap: 8 },
  modalMetricTile: {
    flex: 1,
    backgroundColor: Burgundy.glassDark,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    padding: 10,
    gap: 2,
  },
  modalMKey: { fontFamily: Fonts.sansBold, fontSize: 10, color: Burgundy.creamMuted },
  modalMVal: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  monthBreakdownBox: {
    backgroundColor: Burgundy.glassDark,
    borderRadius: Radii.md,
    borderWidth: 1,
    borderColor: Burgundy.glassBorder,
    padding: 12,
    gap: 8,
  },
  modalMonthRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  modalMonthName: { width: 75, fontFamily: Fonts.sansBold, fontSize: 11, color: Burgundy.creamMuted },
  modalBarContainer: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  modalBarFill: { height: 12, backgroundColor: Burgundy.chilliRed, borderRadius: 6, minWidth: 4 },
  modalBarVal: { fontFamily: Fonts.sansBold, fontSize: 11, color: Burgundy.goldLight },
  dirCard: {
    backgroundColor: Burgundy.glass,
    borderWidth: 1,
    borderColor: Burgundy.glassBorderBright,
    borderRadius: Radii.lg,
    padding: 14,
    overflow: 'hidden',
    position: 'relative',
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  dirTitle: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  dirMeta: { fontFamily: Fonts.sans, fontSize: 11, color: Burgundy.creamMuted },
});
