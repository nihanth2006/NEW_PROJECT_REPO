import React from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Burgundy, Fonts, Radii, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { EmptyState } from '@/components/common/EmptyState';

/** Shared building blocks for the supplier operations screens (orders, deliveries, invoices, godowns, analytics...). */

export function OpsScreen({
  title, showBack = true, avatarText, children, refreshing, onRefresh, bottomPad = 40,
}: {
  title: string; showBack?: boolean; avatarText?: string; children: React.ReactNode;
  refreshing?: boolean; onRefresh?: () => void; bottomPad?: number;
}) {
  return (
    <BurgundyCanvas>
      <TopBar title={title} showBack={showBack} avatarText={avatarText} />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: bottomPad }]}
        refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} /> : undefined}
      >
        {children}
      </ScrollView>
    </BurgundyCanvas>
  );
}

export function OpsCard({ children, onPress }: { children: React.ReactNode; onPress?: () => void }) {
  const body = (
    <View style={styles.card}>
      <FrostedBackdrop />
      {children}
    </View>
  );
  return onPress ? <Pressable onPress={onPress}>{body}</Pressable> : body;
}

export const OpsH = ({ children }: { children: React.ReactNode }) => <Text style={styles.h}>{children}</Text>;
export const OpsTitle = ({ children }: { children: React.ReactNode }) => <Text style={styles.title}>{children}</Text>;
export const OpsCode = ({ children }: { children: React.ReactNode }) => <Text style={styles.code}>{children}</Text>;
export const OpsMuted = ({ children }: { children: React.ReactNode }) => <Text style={styles.muted}>{children}</Text>;

export function OpsRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <View style={styles.kv}>
      <Text style={styles.k}>{label}</Text>
      <Text style={styles.v}>{value === null || value === undefined || value === '' ? '—' : value}</Text>
    </View>
  );
}

export function OpsStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statK}>{label}</Text>
      <Text style={styles.statV}>{value}</Text>
      {sub ? <Text style={styles.muted}>{sub}</Text> : null}
    </View>
  );
}

export function OpsStatGrid({ children }: { children: React.ReactNode }) {
  return <View style={styles.grid}>{children}</View>;
}

export function OpsError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <EmptyState icon="alert-circle-outline" title="Could not load" description={message} actionLabel={onRetry ? 'Retry' : undefined} onAction={onRetry} />
  );
}

export function OpsChips<T extends string>({ options, value, onChange }: { options: { key: T; label: string }[]; value: T; onChange: (k: T) => void }) {
  return (
    <View style={styles.chips}>
      {options.map((o) => (
        <Pressable key={o.key} onPress={() => onChange(o.key)} style={[styles.chip, value === o.key && styles.chipOn]}>
          <Text style={[styles.chipText, value === o.key && styles.chipTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export const inr = (v: number | string | null | undefined) =>
  `Rs. ${Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const dateOnly = (v?: string | null) => (v ? String(v).slice(0, 10) : '');
export const dateTime = (v?: string | null) => (v ? new Date(v).toLocaleString('en-IN') : '');

export const opsStyles = StyleSheet.create({
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

const styles = StyleSheet.create({
  scroll: { width: '100%', maxWidth: 480, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 12, gap: 10 },
  h: { fontFamily: Fonts.serif, fontSize: 18, color: Burgundy.cream, marginTop: 10 },
  card: { backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 14, gap: 6, overflow: 'hidden', position: 'relative', ...WebGlassStyle.card(18) },
  title: { fontFamily: Fonts.serif, fontSize: 16, color: Burgundy.cream },
  code: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.goldLight },
  muted: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted },
  kv: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  k: { fontFamily: Fonts.sans, fontSize: 12, color: Burgundy.creamMuted, flexShrink: 0 },
  v: { fontFamily: Fonts.sansBold, fontSize: 13, color: Burgundy.cream, flexShrink: 1, textAlign: 'right' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  stat: { flexGrow: 1, flexBasis: '45%', backgroundColor: Burgundy.glass, borderWidth: 1, borderColor: Burgundy.glassBorder, borderRadius: Radii.lg, padding: 12, gap: 2 },
  statK: { fontFamily: Fonts.sansBold, fontSize: 10, letterSpacing: 0.8, color: Burgundy.creamMuted },
  statV: { fontFamily: Fonts.serif, fontSize: 20, color: Burgundy.cream },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: Burgundy.glassBorder, backgroundColor: Burgundy.glass },
  chipOn: { backgroundColor: Burgundy.burgundy, borderColor: Burgundy.burgundy },
  chipText: { fontFamily: Fonts.sansBold, fontSize: 12, color: Burgundy.cream },
  chipTextOn: { color: '#fff' },
});
