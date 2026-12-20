import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BrandPalette } from '@/constants/newTheme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import {
  assignProduct,
  loadMappingHistory,
  unassignProduct,
  useProductMapping,
  type MappingHistoryRow,
  type MappingRow,
} from '@/services/newProductMappingService';

type Filter = 'All' | 'Assigned' | 'Unassigned';

export default function NewAdminProductMappingScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const { rows, manufacturers, loading, error, refresh } = useProductMapping();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('All');
  const [openId, setOpenId] = useState<string | null>(null);
  const [mfgId, setMfgId] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [history, setHistory] = useState<MappingHistoryRow[] | null>(null);

  const assigned = rows.filter((r) => r.manufacturerId).length;
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (r.productName.toLowerCase().includes(search.toLowerCase()) || (r.manufacturerName ?? '').toLowerCase().includes(search.toLowerCase())) &&
          (filter === 'All' || (filter === 'Assigned' ? !!r.manufacturerId : !r.manufacturerId))
      ),
    [rows, search, filter]
  );

  const open = useCallback(async (r: MappingRow) => {
    if (openId === r.productId) {
      setOpenId(null);
      return;
    }
    setOpenId(r.productId);
    setMfgId(r.manufacturerId ?? '');
    setNotes(r.notes);
    setReason('');
    setActionError(null);
    setConfirmRemove(false);
    setHistory(null);
    try {
      setHistory(await loadMappingHistory(r.productId));
    } catch (e: any) {
      setHistory([]);
      setActionError(e?.message ?? 'Unable to load history.');
    }
  }, [openId]);

  const runAction = async (fn: () => Promise<void>, okMsg: string, productId: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      showToast(okMsg);
      await refresh();
      setHistory(await loadMappingHistory(productId));
      setConfirmRemove(false);
      setReason('');
    } catch (e: any) {
      setActionError(e?.message ?? 'The request was refused.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="Product Assignments" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={[styles.notice, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={26} variant="elevated" highlightOpacity={0.24} />
          <Ionicons name="git-network-outline" size={20} color={BrandPalette.blue} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.noticeTitle}>
              {assigned} of {rows.length} products assigned
            </Text>
            <Text style={styles.noticeSub}>
              The assigned manufacturer is internal. It routes orders and gates recipes and production, and never changes the maker name customers see. Only approved manufacturers can be chosen. Super admin only.
            </Text>
          </View>
        </View>

        <View style={[styles.searchBox, WebGlassStyle.card(18)]}>
          <FrostedBackdrop intensity={20} />
          <Ionicons name="search" size={18} color={BrandPalette.blue} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search by pickle or manufacturer..."
            placeholderTextColor={BrandPalette.textMuted}
            value={search}
            onChangeText={setSearch}
          />
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {(['All', 'Assigned', 'Unassigned'] as Filter[]).map((f) => (
            <Pressable key={f} onPress={() => setFilter(f)} style={[styles.chip, filter === f && styles.chipActive]}>
              <Text style={[styles.chipText, filter === f && styles.chipTextActive]}>{f}</Text>
            </Pressable>
          ))}
        </ScrollView>

        <SectionTitle title={`Products (${filtered.length} of ${rows.length})`} />
        {loading ? <Text style={styles.stateText}>Loading assignments…</Text> : null}
        {error ? (
          <View style={{ gap: 8 }}>
            <Text style={[styles.stateText, { color: '#B91C1C' }]}>{error}</Text>
            <Button title="Retry" compact variant="secondary" onPress={refresh} />
          </View>
        ) : null}
        {!loading && !error && filtered.length === 0 ? <Text style={styles.stateText}>No products match.</Text> : null}

        <View style={styles.grid}>
          {filtered.map((r) => {
            const isOpen = openId === r.productId;
            return (
              <View key={r.productId} style={[styles.card, WebGlassStyle.card(20)]}>
                <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                <Pressable onPress={() => open(r)} style={{ gap: 4 }}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.name}>{r.productName}</Text>
                    <StatusBadge label={r.manufacturerId ? 'Assigned' : 'Unassigned'} tone={r.manufacturerId ? 'green' : 'amber'} />
                  </View>
                  <Text style={styles.meta}>Customers see maker: {r.customerFacingMaker || '—'}</Text>
                  <Text style={styles.meta}>
                    Responsible manufacturer: {r.manufacturerName ?? 'none'}
                    {r.manufacturerId && r.manufacturerStatus !== 'APPROVED' ? ` (${r.manufacturerStatus})` : ''}
                  </Text>
                  <Text style={styles.meta}>
                    Template: {r.templateStatus ?? 'none'} · Recipe: {r.recipeStatus ?? 'none'} · Finished jars: {r.finishedJars}
                  </Text>
                </Pressable>

                {isOpen ? (
                  <View style={styles.panel}>
                    <Text style={styles.label}>Assign to approved manufacturer</Text>
                    {manufacturers.length === 0 ? (
                      <Text style={styles.pending}>No approved manufacturers exist yet.</Text>
                    ) : (
                      manufacturers.map((m) => (
                        <Pressable
                          key={m.manufacturerId}
                          onPress={() => setMfgId(m.manufacturerId)}
                          style={[styles.option, mfgId === m.manufacturerId && styles.optionActive]}
                        >
                          <Text style={[styles.optionText, mfgId === m.manufacturerId && { color: BrandPalette.white }]}>
                            {m.companyName}
                            {m.city ? ` · ${m.city}` : ''} · {m.assignedProducts} assigned
                          </Text>
                        </Pressable>
                      ))
                    )}
                    <Text style={styles.label}>Internal notes (optional)</Text>
                    <TextInput style={styles.input} value={notes} onChangeText={setNotes} placeholder="Notes" placeholderTextColor={BrandPalette.textMuted} />
                    <Text style={styles.label}>Reason {r.manufacturerId ? '(required to reassign or remove)' : '(optional)'}</Text>
                    <TextInput style={styles.input} value={reason} onChangeText={setReason} placeholder="Reason" placeholderTextColor={BrandPalette.textMuted} />
                    {actionError ? <Text style={[styles.stateText, { color: '#B91C1C' }]}>{actionError}</Text> : null}
                    <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                      <Button
                        title={r.manufacturerId ? 'Save assignment' : 'Assign'}
                        compact
                        disabled={busy || !mfgId || mfgId === r.manufacturerId && notes === r.notes}
                        onPress={() =>
                          runAction(() => assignProduct(r.productId, mfgId, notes.trim(), reason.trim()), 'Assignment saved', r.productId)
                        }
                      />
                      {r.manufacturerId ? (
                        confirmRemove ? (
                          <Button
                            title="Confirm removal"
                            compact
                            variant="secondary"
                            disabled={busy}
                            onPress={() => runAction(() => unassignProduct(r.productId, reason.trim()), 'Assignment removed', r.productId)}
                          />
                        ) : (
                          <Button title="Remove assignment" compact variant="secondary" disabled={busy} onPress={() => setConfirmRemove(true)} />
                        )
                      ) : null}
                    </View>

                    <Text style={[styles.label, { marginTop: 8 }]}>History</Text>
                    {history === null ? <Text style={styles.meta}>Loading history…</Text> : null}
                    {history && history.length === 0 ? <Text style={styles.meta}>No changes recorded yet.</Text> : null}
                    {(history ?? []).map((h) => (
                      <Text key={h.id} style={styles.meta}>
                        {new Date(h.changedAt).toLocaleString()} · {h.action}
                        {h.fromManufacturer ? ` · from ${h.fromManufacturer}` : ''}
                        {h.toManufacturer ? ` · to ${h.toManufacturer}` : ''}
                        {h.reason ? ` · "${h.reason}"` : ''}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 16,
    marginBottom: 16,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  noticeTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: BrandPalette.textDark },
  noticeSub: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary, lineHeight: 16 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.lg,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginBottom: 12,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  searchInput: { flex: 1, fontFamily: Fonts.sans, fontSize: 13, color: BrandPalette.textDark },
  filterRow: { gap: 8, marginBottom: 12 },
  chip: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: Radii.pill,
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
  },
  chipActive: { backgroundColor: BrandPalette.blue, borderColor: BrandPalette.blue },
  chipText: { fontFamily: Fonts.sansMedium, fontSize: 11, color: BrandPalette.textDark },
  chipTextActive: { fontFamily: Fonts.sansBold, color: BrandPalette.white },
  stateText: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary, marginVertical: 8 },
  grid: { gap: 12 },
  card: {
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 15,
    gap: 8,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  name: { fontFamily: Fonts.serif, fontSize: 17, color: BrandPalette.textDark, flex: 1 },
  meta: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary },
  pending: { fontFamily: Fonts.sansBold, fontSize: 11, color: '#B45309' },
  panel: { gap: 6, borderTopWidth: 1, borderTopColor: BrandPalette.border, paddingTop: 10 },
  label: { fontFamily: Fonts.sansBold, fontSize: 11, color: BrandPalette.textDark },
  option: { borderWidth: 1, borderColor: BrandPalette.border, borderRadius: Radii.lg, paddingHorizontal: 12, paddingVertical: 9 },
  optionActive: { backgroundColor: BrandPalette.blue, borderColor: BrandPalette.blue },
  optionText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: BrandPalette.textDark },
  input: {
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.lg,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: Fonts.sans,
    fontSize: 12,
    color: BrandPalette.textDark,
  },
});
