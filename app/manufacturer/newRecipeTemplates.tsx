import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BrandPalette } from '@/constants/newTheme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { useRecipeTemplates } from '@/services/newRecipeTemplateService';

export default function NewRecipeTemplatesScreen() {
  const router = useRouter();
  const { templates, loading, error, refresh } = useRecipeTemplates();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [kind, setKind] = useState<'All' | 'VEGETARIAN' | 'NON_VEGETARIAN'>('All');

  const categories = useMemo(() => ['All', ...Array.from(new Set(templates.map((t) => t.category).filter(Boolean)))], [templates]);

  const filtered = templates.filter(
    (t) =>
      (t.name.toLowerCase().includes(search.toLowerCase()) || t.templateCode.toLowerCase().includes(search.toLowerCase())) &&
      (category === 'All' || t.category === category) &&
      (kind === 'All' || t.classification === kind)
  );
  const verified = templates.filter((t) => t.status === 'VERIFIED').length;

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="Recipe Template Library" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={[styles.notice, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={26} variant="elevated" highlightOpacity={0.24} />
          <Ionicons name="flask-outline" size={20} color="#B45309" />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.noticeTitle}>Reference templates, not validated recipes</Text>
            <Text style={styles.noticeSub}>
              {verified === 0
                ? 'No template has been verified by a food technologist yet. '
                : `${verified} of ${templates.length} templates are verified. `}
              Shelf life and maturation are PENDING VALIDATION. Safety values are marked REQUIRES FOOD TECHNOLOGIST VALIDATION. Copying a template creates your own draft that still needs admin approval.
            </Text>
          </View>
        </View>

        <View style={[styles.searchBox, WebGlassStyle.card(18)]}>
          <FrostedBackdrop intensity={20} />
          <Ionicons name="search" size={18} color={BrandPalette.blue} />
          <TextInput
            style={styles.searchInput}
            placeholder="Search by pickle name or template code..."
            placeholderTextColor={BrandPalette.textMuted}
            value={search}
            onChangeText={setSearch}
          />
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {categories.map((c) => (
            <Pressable key={c} onPress={() => setCategory(c)} style={[styles.chip, category === c && styles.chipActive]}>
              <Text style={[styles.chipText, category === c && styles.chipTextActive]}>{c}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {(['All', 'VEGETARIAN', 'NON_VEGETARIAN'] as const).map((k) => (
            <Pressable key={k} onPress={() => setKind(k)} style={[styles.chip, kind === k && styles.chipActive]}>
              <Text style={[styles.chipText, kind === k && styles.chipTextActive]}>
                {k === 'All' ? 'All types' : k === 'VEGETARIAN' ? 'Vegetarian' : 'Non-vegetarian'}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        <SectionTitle title={`Templates (${filtered.length} of ${templates.length})`} />

        {loading ? <Text style={styles.stateText}>Loading templates…</Text> : null}
        {error ? (
          <View style={{ gap: 8 }}>
            <Text style={[styles.stateText, { color: '#B91C1C' }]}>{error}</Text>
            <Button title="Retry" compact variant="secondary" onPress={refresh} />
          </View>
        ) : null}
        {!loading && !error && templates.length === 0 ? (
          <Text style={styles.stateText}>
            No templates are visible to this account. Templates are available to approved manufacturers and admins only.
          </Text>
        ) : null}

        <View style={styles.grid}>
          {filtered.map((t) => (
            <Pressable
              key={t.id}
              onPress={() => router.push(`/manufacturer/newRecipeTemplateDetails?templateId=${t.id}` as any)}
              style={({ pressed }) => [styles.card, WebGlassStyle.card(20), pressed && { opacity: 0.9 }]}
            >
              <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
              <View style={styles.cardHeader}>
                <Text style={styles.code}>{t.templateCode}</Text>
                <StatusBadge label={t.status === 'VERIFIED' ? 'Verified' : 'Unverified'} tone={t.status === 'VERIFIED' ? 'green' : 'amber'} />
              </View>
              <Text style={styles.name}>{t.name}</Text>
              <Text style={styles.meta}>
                {t.category} · {t.classification === 'NON_VEGETARIAN' ? 'Non-vegetarian' : 'Vegetarian'} · {t.spiceLevel}
              </Text>
              <Text style={styles.meta}>
                {t.familyName} · {t.ingredientCount} ingredients
              </Text>
              <Text style={styles.pending}>Shelf life: {t.shelfLifeStatus === 'VALIDATED' ? 'validated' : 'PENDING VALIDATION'}</Text>
            </Pressable>
          ))}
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
    borderColor: '#D97706',
    borderRadius: Radii.xl,
    padding: 16,
    marginBottom: 16,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  noticeTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: '#B45309' },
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
  stateText: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary, marginVertical: 12 },
  grid: { gap: 12 },
  card: {
    backgroundColor: BrandPalette.white,
    borderWidth: 1,
    borderColor: BrandPalette.border,
    borderRadius: Radii.xl,
    padding: 15,
    gap: 5,
    overflow: 'hidden',
    position: 'relative',
    ...Shadows.card,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  code: { fontFamily: Fonts.sansBold, fontSize: 11, color: BrandPalette.blue },
  name: { fontFamily: Fonts.serif, fontSize: 18, color: BrandPalette.textDark },
  meta: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary },
  pending: { fontFamily: Fonts.sansBold, fontSize: 11, color: '#B45309', marginTop: 2 },
});
