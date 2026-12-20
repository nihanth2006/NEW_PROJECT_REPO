import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Fonts, Radii, Shadows, WebGlassStyle } from '@/constants/theme';
import { BrandPalette } from '@/constants/newTheme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { FrostedBackdrop } from '@/components/common/FrostedBackdrop';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { SectionTitle } from '@/components/common/SectionTitle';
import { Button } from '@/components/common/Button';
import { copyTemplateToDraft, useRecipeTemplate } from '@/services/newRecipeTemplateService';

function Card({ children }: { children: React.ReactNode }) {
  return (
    <View style={[styles.card, WebGlassStyle.card(20)]}>
      <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
      {children}
    </View>
  );
}

const pct = (v: number | null) => (v === null ? '-' : `${Math.round(v * 100)}%`);

export default function NewRecipeTemplateDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const templateId = params.templateId as string | undefined;
  const { template: t, loading, error } = useRecipeTemplate(templateId);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  if (!t) {
    return (
      <BurgundyCanvas style={styles.root}>
        <TopBar title="Template" showBack />
        <View style={styles.center}>
          <Text style={styles.body}>{loading ? 'Loading template…' : error ?? 'Template not found or not visible to this account.'}</Text>
          <Button title="Back to library" variant="secondary" onPress={() => router.back()} />
        </View>
      </BurgundyCanvas>
    );
  }

  const doCopy = async () => {
    setBusy(true);
    setCopyError(null);
    try {
      await copyTemplateToDraft(t.id, 'Copied from template library');
      router.replace(`/manufacturer/newRecipeForm?productId=${t.productId}` as any);
    } catch (e: any) {
      // Real server refusal (not an approved manufacturer, no product mapping, etc.): never faked.
      setCopyError(e?.message ?? 'Could not copy this template.');
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  const allergens = t.foodSafety?.allergens ?? {};
  const totals = t.yieldInfo?.totals ?? {};

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title={t.name} showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Card>
          <View style={styles.row}>
            <Text style={styles.code}>
              {t.templateCode} · v{t.version}
            </Text>
            <StatusBadge label={t.status === 'VERIFIED' ? 'Verified' : 'Unverified'} tone={t.status === 'VERIFIED' ? 'green' : 'amber'} />
          </View>
          <Text style={styles.body}>{t.basicInfo.description}</Text>
          <Text style={styles.meta}>
            {t.category} · {t.classification === 'NON_VEGETARIAN' ? 'Non-vegetarian' : 'Vegetarian'} · {t.familyName}
          </Text>
          <Text style={styles.meta}>
            Heat: {t.spiceLevel} · Sourness: {t.basicInfo.sournessLevel} · Oil: {t.basicInfo.oilLevel}
          </Text>
          <Text style={styles.meta}>Live label: {t.basicInfo.labelIngredients}</Text>
          <Text style={styles.pending}>
            Shelf life: {t.shelfLifeStatus === 'VALIDATED' ? 'validated' : 'PENDING VALIDATION'} · Maturation:{' '}
            {t.maturationStatus === 'VALIDATED' ? 'validated' : 'PENDING VALIDATION'}
          </Text>
        </Card>

        <Card>
          <Text style={styles.cardTitle}>Copy to my recipes</Text>
          <Text style={styles.body}>
            Creates your own DRAFT recipe from this template. It is not approved and cannot start production until you submit it and an admin approves it. Your existing approved recipes are never overwritten.
          </Text>
          {copyError ? <Text style={[styles.body, { color: '#B91C1C' }]}>{copyError}</Text> : null}
          {confirming ? (
            <View style={{ gap: 8 }}>
              <Text style={[styles.body, { fontFamily: Fonts.sansBold }]}>Create a draft recipe for {t.name}?</Text>
              <Button title={busy ? 'Copying…' : 'Yes, create my draft'} onPress={doCopy} disabled={busy} />
              <Button title="Cancel" variant="secondary" onPress={() => setConfirming(false)} disabled={busy} />
            </View>
          ) : (
            <Button title="Copy template to my draft" onPress={() => setConfirming(true)} />
          )}
        </Card>

        <SectionTitle title={`Ingredients (${t.ingredients.length}) per 1 kg finished`} />
        <Card>
          {t.ingredients.map((i) => (
            <View key={i.materialKey} style={styles.ingRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.ingName}>
                  {i.materialName}
                  {i.isMain ? '  (main)' : ''}
                </Text>
                <Text style={styles.meta}>
                  prep loss {pct(i.prepLoss)} · process loss {pct(i.processLoss)} · finished {i.finishedGPerKg ?? '-'} g/kg
                  {i.onLiveLabel ? '' : ' · not on live label'}
                </Text>
              </View>
              <Text style={styles.qty}>
                {i.quantityPerKg} {i.unit}
              </Text>
            </View>
          ))}
          <Text style={styles.meta}>
            Gross input {totals.grossG ?? '-'} g for {totals.finishedG ?? 1000} g finished (yield {totals.yieldPct ?? '-'}%). Losses are assumptions until a yield trial.
          </Text>
          <Text style={styles.pending}>Cost: PRICE DATA MISSING (no verified ingredient prices on record)</Text>
        </Card>

        <SectionTitle title="Process steps" />
        <Card>
          {t.process.map((s) => (
            <View key={s.n} style={styles.step}>
              <Text style={styles.ingName}>
                {s.n}. {s.title}
              </Text>
              {s.qty ? <Text style={styles.meta}>Materials: {s.qty}</Text> : null}
              {s.equipment ? <Text style={styles.meta}>Equipment: {s.equipment}</Text> : null}
              {s.temp || s.time ? (
                <Text style={styles.meta}>
                  Temp: {s.temp ?? '-'} · Time: {s.time ?? '-'}
                </Text>
              ) : null}
              {s.result ? <Text style={styles.meta}>Expected: {s.result}</Text> : null}
              {s.qc ? <Text style={styles.meta}>QC: {s.qc}</Text> : null}
              {s.basis ? <Text style={styles.pending}>{s.basis}</Text> : null}
            </View>
          ))}
        </Card>

        {t.specialInstructions.length > 0 ? (
          <>
            <SectionTitle title="Special instructions" />
            <Card>
              {t.specialInstructions.map((x, idx) => (
                <Text key={idx} style={styles.body}>
                  • {x}
                </Text>
              ))}
            </Card>
          </>
        ) : null}

        <SectionTitle title="Quality control" />
        <Card>
          {t.qualityControl.map((q, idx) => (
            <View key={idx} style={styles.step}>
              <Text style={styles.ingName}>{q[0]}</Text>
              <Text style={styles.meta}>Method: {q[1]}</Text>
              <Text style={styles.meta}>Criterion: {q[2]}</Text>
            </View>
          ))}
        </Card>

        <SectionTitle title="Packaging and storage" />
        <Card>
          {Object.entries(t.packagingStorage).map(([k, v]) => (
            <Text key={k} style={styles.body}>
              <Text style={{ fontFamily: Fonts.sansBold }}>{k}: </Text>
              {String(v)}
            </Text>
          ))}
        </Card>

        <SectionTitle title="Food safety" />
        <Card>
          <Text style={styles.cardTitle}>Allergens</Text>
          <Text style={styles.body}>Recipe: {(allergens.recipe ?? []).join(', ') || 'none identified'}</Text>
          <Text style={styles.body}>Live label: {allergens.liveLabel ?? '-'}</Text>
          {(allergens.flags ?? []).length > 0 ? <Text style={styles.pending}>Flags: {(allergens.flags ?? []).join(', ')}</Text> : null}
          <Text style={styles.cardTitle}>Critical control points</Text>
          {(t.foodSafety.ccps ?? []).map((c: string, idx: number) => (
            <Text key={idx} style={styles.body}>
              • {c}
            </Text>
          ))}
          <Text style={styles.cardTitle}>Validation required</Text>
          {(t.foodSafety.validation ?? []).map((c: string, idx: number) => (
            <Text key={idx} style={styles.body}>
              • {c}
            </Text>
          ))}
        </Card>
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116, gap: 12 },
  center: { flex: 1, padding: 24, gap: 12, justifyContent: 'center' },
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
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  code: { fontFamily: Fonts.sansBold, fontSize: 11, color: BrandPalette.blue },
  cardTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: BrandPalette.textDark, marginTop: 4 },
  body: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textDark, lineHeight: 17 },
  meta: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary, lineHeight: 16 },
  pending: { fontFamily: Fonts.sansBold, fontSize: 11, color: '#B45309' },
  ingRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 4 },
  ingName: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.textDark },
  qty: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.blue },
  step: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: BrandPalette.border, gap: 2 },
});
