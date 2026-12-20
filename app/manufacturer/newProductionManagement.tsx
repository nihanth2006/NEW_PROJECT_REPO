import React, { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Burgundy, BurgundyCanvas, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { TopBar } from '@/components/common/TopBar';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { supabase } from '@/lib/supabase';

type Batch = {
  id: string; batch_code: string; product_name: string; planned_output_kg: number; produced_kg: number | null;
  wastage_kg: number; status: string; production_date: string; eligible_date: string; shelf_life_days: number;
  new_batch_lot_consumption: { quantity: number; material_key: string; new_raw_material_lots: { lot_code: string; unit: string; material_name: string } | null }[];
};

const STATUS_LABEL: Record<string, string> = {
  IN_PRODUCTION: 'In production', MATURING: 'Maturing', QC_PENDING: 'Awaiting QC',
  NEEDS_REVIEW: 'QC needs review', QC_APPROVED: 'QC approved', QC_REJECTED: 'QC rejected',
};
const tone = (s: string) => (s === 'QC_APPROVED' ? 'green' : s === 'QC_REJECTED' ? 'red' : s === 'IN_PRODUCTION' ? 'blue' : 'amber');

/** Production batches, straight from the backend. Starting a batch (recipe + stock check) is done on the verification screen. */
export default function NewProductionManagementScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!supabase) { setLoading(false); return; }
    const { data, error } = await supabase
      .from('new_production_batches')
      .select('id, batch_code, product_name, planned_output_kg, produced_kg, wastage_kg, status, production_date, eligible_date, shelf_life_days, new_batch_lot_consumption(quantity, material_key, new_raw_material_lots(lot_code, unit, material_name))')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) showToast(error.message); else setBatches((data ?? []) as any);
    setLoading(false);
  }, [showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const today = new Date().toISOString().slice(0, 10);
  return (
    <BurgundyCanvas>
      <TopBar title="Production Batches" showBack avatarText="PB" />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Button title="Start New Batch (select recipe)" fullWidth onPress={() => router.push('/manufacturer/newBatchRecipeVerification' as any)} />
        {!loading && batches.length === 0 ? (
          <View style={styles.card}>
            <FrostedBackdrop />
            <Ionicons name="flame-outline" size={34} color={Burgundy.creamMuted} />
            <Text style={styles.title}>No production batches yet</Text>
            <Text style={styles.muted}>A batch starts only from an admin-approved recipe with enough unexpired raw stock. Raw materials are consumed oldest-expiry first.</Text>
          </View>
        ) : null}
        {batches.map((b) => (
          <View key={b.id} style={styles.card}>
            <FrostedBackdrop />
            <View style={styles.row}>
              <Text style={[styles.code, { flex: 1 }]}>{b.batch_code}</Text>
              <StatusBadge label={STATUS_LABEL[b.status] ?? b.status} tone={tone(b.status) as any} />
            </View>
            <Text style={styles.title}>{b.product_name}</Text>
            <Text style={styles.muted}>
              Planned {Number(b.planned_output_kg)} kg
              {b.produced_kg != null ? ` · produced ${Number(b.produced_kg)} kg · wastage ${Number(b.wastage_kg)} kg` : ' · output not recorded yet'}
            </Text>
            <Text style={styles.muted}>
              Started {b.production_date} · QC eligible from {b.eligible_date}
              {b.status === 'MATURING' && b.eligible_date > today ? ' (maturation in progress)' : ''}
            </Text>
            {b.new_batch_lot_consumption?.length ? (
              <Text style={styles.muted}>
                Consumed: {b.new_batch_lot_consumption.map((c) => `${c.new_raw_material_lots?.material_name ?? c.material_key} ${Number(c.quantity)} ${c.new_raw_material_lots?.unit ?? ''} [${c.new_raw_material_lots?.lot_code ?? 'lot'}]`).join(' · ')}
              </Text>
            ) : null}
            {b.status !== 'QC_APPROVED' && b.status !== 'QC_REJECTED' ? (
              <Button
                title={b.status === 'IN_PRODUCTION' ? 'Record output & maturation' : 'Open QC'}
                compact
                onPress={() => router.push('/manufacturer/newQualityFinishedStock' as any)}
              />
            ) : null}
          </View>
        ))}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 16, paddingBottom: 100, gap: 12 },
  card: { marginTop: 10, backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 8, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  title: { fontFamily: Fonts.serif, fontSize: 17, color: Burgundy.cream },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
});
