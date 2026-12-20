import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BrandPalette } from '@/constants/newTheme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';
import { useAppStore } from '@/store/useAppStore';

/**
 * Verification step for digitised notebook rows. Flagged rows (low OCR confidence, missing date, amount ≠ qty × price)
 * must be reviewed and explicitly confirmed here. Only VERIFIED rows ever reach forecasting.
 */
export default function NewSalesVerificationScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [rows, setRows] = useState<any[]>([]);
  const [readiness, setReadiness] = useState<any[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!supabase) return;
    const { data } = await supabase
      .from('new_sales_records')
      .select('*')
      .eq('status', 'PENDING_VERIFICATION')
      .order('created_at', { ascending: true });
    setRows(data ?? []);
    try {
      setReadiness(await newMfgBackend.forecastReadiness(3));
    } catch {
      setReadiness([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const act = async (id: string, kind: 'verify' | 'reject') => {
    setBusy(id);
    try {
      if (kind === 'verify') await newMfgBackend.salesVerify([id], true);
      else await newMfgBackend.salesReject([id]);
      showToast(kind === 'verify' ? 'Row verified.' : 'Row rejected.');
      await load();
    } catch (e: any) {
      showToast(e?.message || 'Action failed.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="Verify Digitised Sales" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <SectionTitle title={`Pending verification (${rows.length})`} />
        {rows.length === 0 ? (
          <View style={[styles.card, WebGlassStyle.card(20)]}>
            <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
            <Text style={styles.sub}>Nothing waiting. Digitise a notebook page to add rows for review.</Text>
          </View>
        ) : (
          rows.map((r) => (
            <View key={r.id} style={[styles.card, WebGlassStyle.card(20)]}>
              <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
              <View style={styles.rowBetween}>
                <Text style={styles.title}>{r.product_name}</Text>
                <StatusBadge label={r.needs_review ? 'NEEDS REVIEW' : 'CLEAN'} tone={r.needs_review ? 'amber' : 'green'} />
              </View>
              <Text style={styles.sub}>
                {r.sale_date ?? 'No date'} · {Number(r.quantity)} {r.unit} @ ₹{Number(r.unit_price)} = ₹{Number(r.total_amount)}
                {r.customer_name ? ` · ${r.customer_name}` : ''}
              </Text>
              {(r.review_reasons ?? []).map((reason: string) => (
                <Text key={reason} style={styles.warn}>• {reason}</Text>
              ))}
              <View style={styles.actions}>
                <View style={{ flex: 1 }}>
                  <Button
                    title="Verify"
                    compact
                    disabled={busy === r.id || !r.sale_date}
                    onPress={() => act(r.id, 'verify')}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Button title="Reject" compact variant="secondary" disabled={busy === r.id} onPress={() => act(r.id, 'reject')} />
                </View>
              </View>
              {!r.sale_date && <Text style={styles.warn}>A date is required before this row can be verified.</Text>}
            </View>
          ))
        )}

        <SectionTitle title="Forecast data readiness" />
        {readiness.length === 0 ? (
          <View style={[styles.card, WebGlassStyle.card(20)]}>
            <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
            <Text style={styles.sub}>Insufficient historical data: no verified sales yet, so no forecast can be produced.</Text>
          </View>
        ) : (
          readiness.map((p) => (
            <View key={p.productName} style={[styles.card, WebGlassStyle.card(20)]}>
              <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
              <View style={styles.rowBetween}>
                <Text style={styles.title}>{p.productName}</Text>
                <StatusBadge label={p.sufficient ? 'READY' : 'INSUFFICIENT'} tone={p.sufficient ? 'green' : 'amber'} />
              </View>
              <Text style={styles.sub}>{p.message}</Text>
            </View>
          ))
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116, gap: 12 },
  card: {
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 15,
    gap: 6,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  title: { fontFamily: Fonts.sansBold, fontSize: 14, color: BrandPalette.textDark, flex: 1 },
  sub: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary },
  warn: { fontFamily: Fonts.sans, fontSize: 12, color: '#B45309' },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6 },
});
