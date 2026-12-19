import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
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
  approveRecipe,
  loadRecipeAudit,
  loadRecipeQueue,
  loadTemplateValidationRows,
  loadValidationReport,
  recordTemplateValidation,
  rejectRecipe,
  setRecipeEvidence,
  verifyTemplate,
  type QueueStatus,
  type QueuedRecipe,
  type RecipeAuditEntry,
  type TemplateValidationRow,
  type ValidationCheck,
} from '@/services/newRecipeWorkflowService';

type Tab = 'Recipes' | 'Template validation';
const STATUSES: QueueStatus[] = ['SUBMITTED', 'REJECTED', 'APPROVED'];

export default function NewAdminRecipeReviewScreen() {
  const showToast = useAppStore((s) => s.showToast);
  const [tab, setTab] = useState<Tab>('Recipes');
  const [status, setStatus] = useState<QueueStatus>('SUBMITTED');
  const [queue, setQueue] = useState<QueuedRecipe[]>([]);
  const [templates, setTemplates] = useState<TemplateValidationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [checks, setChecks] = useState<ValidationCheck[] | null>(null);
  const [ready, setReady] = useState(false);
  const [audit, setAudit] = useState<RecipeAuditEntry[] | null>(null);
  const [evidence, setEvidence] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // template validation form
  const [tplOpen, setTplOpen] = useState<string | null>(null);
  const [tShelf, setTShelf] = useState('');
  const [tMat, setTMat] = useState('');
  const [tEvidence, setTEvidence] = useState('');
  const [tName, setTName] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'Recipes') setQueue(await loadRecipeQueue(status));
      else setTemplates(await loadTemplateValidationRows());
    } catch (e: any) {
      setError(e?.message ?? 'Unable to load.');
    } finally {
      setLoading(false);
    }
  }, [tab, status]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const openRecipe = async (r: QueuedRecipe) => {
    if (openId === r.recipeId) { setOpenId(null); return; }
    setOpenId(r.recipeId);
    setEvidence(r.evidenceReference);
    setReason('');
    setActionError(null);
    setChecks(null);
    setAudit(null);
    try {
      const [rep, a] = await Promise.all([loadValidationReport(r.recipeId), loadRecipeAudit(r.recipeId)]);
      setChecks(rep.checks);
      setReady(rep.readyForApproval);
      setAudit(a);
    } catch (e: any) {
      setActionError(e?.message ?? 'Unable to load the validation report.');
    }
  };

  const act = async (fn: () => Promise<unknown>, okMsg: string, afterId?: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      showToast(okMsg);
      await load();
      if (afterId) {
        const [rep, a] = await Promise.all([loadValidationReport(afterId), loadRecipeAudit(afterId)]).catch(() => [null, null] as const);
        if (rep) { setChecks(rep.checks); setReady(rep.readyForApproval); }
        if (a) setAudit(a);
      }
    } catch (e: any) {
      setActionError(e?.message ?? 'The request was refused.');
    } finally {
      setBusy(false);
    }
  };

  const num = (v: string) => (v.trim() === '' ? null : Number.parseInt(v, 10));

  return (
    <BurgundyCanvas style={styles.root}>
      <TopBar title="Recipe Review & Validation" showBack />
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <View style={[styles.notice, WebGlassStyle.elevated(24)]}>
          <FrostedBackdrop intensity={26} variant="elevated" highlightOpacity={0.24} />
          <Text style={styles.noticeTitle}>Nothing here is validated automatically</Text>
          <Text style={styles.noticeSub}>
            A recipe can be approved only with a recorded evidence reference and validated shelf life and maturation values. Enter values only from a food technologist report, a lab result or an approved specification.
          </Text>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {(['Recipes', 'Template validation'] as Tab[]).map((t) => (
            <Pressable key={t} onPress={() => setTab(t)} style={[styles.chip, tab === t && styles.chipActive]}>
              <Text style={[styles.chipText, tab === t && styles.chipTextActive]}>{t}</Text>
            </Pressable>
          ))}
        </ScrollView>

        {tab === 'Recipes' ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
            {STATUSES.map((s) => (
              <Pressable key={s} onPress={() => setStatus(s)} style={[styles.chip, status === s && styles.chipActive]}>
                <Text style={[styles.chipText, status === s && styles.chipTextActive]}>{s.charAt(0) + s.slice(1).toLowerCase()}</Text>
              </Pressable>
            ))}
          </ScrollView>
        ) : null}

        {loading ? <Text style={styles.stateText}>Loading…</Text> : null}
        {error ? (
          <View style={{ gap: 8 }}>
            <Text style={[styles.stateText, { color: '#B91C1C' }]}>{error}</Text>
            <Button title="Retry" compact variant="secondary" onPress={load} />
          </View>
        ) : null}

        {tab === 'Recipes' ? (
          <>
            <SectionTitle title={`${status.charAt(0) + status.slice(1).toLowerCase()} recipes (${queue.length})`} />
            {!loading && !error && queue.length === 0 ? <Text style={styles.stateText}>No {status.toLowerCase()} recipes.</Text> : null}
            <View style={styles.grid}>
              {queue.map((r) => {
                const isOpen = openId === r.recipeId;
                return (
                  <View key={r.recipeId} style={[styles.card, WebGlassStyle.card(20)]}>
                    <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                    <Pressable onPress={() => openRecipe(r)} style={{ gap: 4 }}>
                      <View style={styles.cardHeader}>
                        <Text style={styles.name}>{r.productName}</Text>
                        <StatusBadge label={`v${r.revision} · ${r.status.toLowerCase()}`} tone={r.status === 'APPROVED' ? 'green' : r.status === 'REJECTED' ? 'red' : 'amber'} />
                      </View>
                      <Text style={styles.meta}>{r.manufacturerName}{r.templateCode ? ` · from template ${r.templateCode}` : ''}</Text>
                      <Text style={styles.meta}>
                        Shelf life: {r.shelfLifeDays == null ? 'PENDING VALIDATION' : `${r.shelfLifeDays} days`} · Maturation: {r.maturationDays == null ? 'PENDING VALIDATION' : `${r.maturationDays} days`}
                      </Text>
                    </Pressable>
                    {isOpen ? (
                      <View style={styles.panel}>
                        <Text style={styles.label}>Ingredients per 1 kg finished</Text>
                        {r.ingredients.map((i) => (
                          <Text key={i.materialName} style={styles.meta}>{i.materialName}: {i.quantityPerKg} {i.unit}</Text>
                        ))}
                        {r.processNotes ? <Text style={styles.meta}>{r.processNotes}</Text> : null}
                        <Text style={styles.label}>Validation checks</Text>
                        {checks === null ? <Text style={styles.meta}>Loading…</Text> : null}
                        {(checks ?? []).map((c) => (
                          <Text key={c.key} style={[styles.meta, { color: c.ok ? '#15803D' : '#B91C1C' }]}>
                            {c.ok ? '✓' : '✗'} {c.message}
                          </Text>
                        ))}
                        {r.status === 'SUBMITTED' || r.status === 'DRAFT' ? (
                          <>
                            <Text style={styles.label}>Evidence reference</Text>
                            <TextInput style={styles.input} value={evidence} onChangeText={setEvidence} placeholder="Report number / document / date" placeholderTextColor={BrandPalette.textMuted} />
                            <Button
                              title="Save evidence"
                              compact
                              variant="secondary"
                              disabled={busy || evidence.trim().length < 10 || evidence.trim() === r.evidenceReference}
                              onPress={() => act(() => setRecipeEvidence(r.recipeId, evidence.trim()), 'Evidence saved', r.recipeId)}
                            />
                          </>
                        ) : r.evidenceReference ? (
                          <Text style={styles.meta}>Evidence: {r.evidenceReference}</Text>
                        ) : null}
                        {r.rejectionReason ? <Text style={[styles.meta, { color: '#B91C1C' }]}>Rejected: {r.rejectionReason}</Text> : null}
                        {r.status === 'SUBMITTED' ? (
                          <>
                            <Text style={styles.label}>Rejection reason (required to reject)</Text>
                            <TextInput style={styles.input} value={reason} onChangeText={setReason} placeholder="Reason" placeholderTextColor={BrandPalette.textMuted} />
                            <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                              <Button
                                title="Approve"
                                compact
                                disabled={busy || !ready}
                                onPress={() => act(() => approveRecipe(r.recipeId), 'Recipe approved')}
                              />
                              <Button
                                title="Reject"
                                compact
                                variant="secondary"
                                disabled={busy || reason.trim().length < 3}
                                onPress={() => act(() => rejectRecipe(r.recipeId, reason.trim()), 'Recipe rejected')}
                              />
                            </View>
                            {!ready && checks ? <Text style={styles.pending}>Approval is disabled until every check passes.</Text> : null}
                          </>
                        ) : null}
                        {actionError ? <Text style={[styles.stateText, { color: '#B91C1C' }]}>{actionError}</Text> : null}
                        <Text style={styles.label}>Audit trail</Text>
                        {audit === null ? <Text style={styles.meta}>Loading…</Text> : null}
                        {(audit ?? []).map((a) => (
                          <Text key={a.id} style={styles.meta}>
                            {new Date(a.createdAt).toLocaleString()} · {a.actorRole} · {a.event}
                            {a.toStatus ? ` → ${a.toStatus}` : ''}
                            {a.detail?.rejectionReason ? ` ("${a.detail.rejectionReason}")` : ''}
                          </Text>
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </>
        ) : (
          <>
            <SectionTitle title={`Templates (${templates.length})`} />
            <View style={styles.grid}>
              {templates.map((t) => {
                const isOpen = tplOpen === t.templateId;
                const editable = t.status === 'DRAFT' || t.status === 'UNDER_REVIEW';
                return (
                  <View key={t.templateId} style={[styles.card, WebGlassStyle.card(20)]}>
                    <FrostedBackdrop intensity={22} variant="default" highlightOpacity={0.2} />
                    <Pressable
                      onPress={() => {
                        setTplOpen(isOpen ? null : t.templateId);
                        setTShelf(''); setTMat(''); setTEvidence(''); setTName(''); setActionError(null);
                      }}
                      style={{ gap: 4 }}
                    >
                      <View style={styles.cardHeader}>
                        <Text style={styles.name}>{t.productName}</Text>
                        <StatusBadge label={t.status === 'VERIFIED' ? 'Verified' : t.status === 'UNDER_REVIEW' ? 'Under review' : 'Draft'} tone={t.status === 'VERIFIED' ? 'green' : 'amber'} />
                      </View>
                      <Text style={styles.meta}>
                        {t.templateCode} · Shelf life: {t.shelfLifeStatus === 'VALIDATED' ? `${t.shelfLifeDays} days` : 'PENDING VALIDATION'} · Maturation: {t.maturationStatus === 'VALIDATED' ? `${t.maturationDays} days` : 'PENDING VALIDATION'}
                      </Text>
                    </Pressable>
                    {isOpen && editable ? (
                      <View style={styles.panel}>
                        <Text style={styles.label}>Validated shelf life (days) — leave blank if unknown</Text>
                        <TextInput style={styles.input} value={tShelf} onChangeText={setTShelf} keyboardType="number-pad" placeholder="Days" placeholderTextColor={BrandPalette.textMuted} />
                        <Text style={styles.label}>Validated maturation (days) — leave blank if unknown</Text>
                        <TextInput style={styles.input} value={tMat} onChangeText={setTMat} keyboardType="number-pad" placeholder="Days" placeholderTextColor={BrandPalette.textMuted} />
                        <Text style={styles.label}>Evidence reference (required)</Text>
                        <TextInput style={styles.input} value={tEvidence} onChangeText={setTEvidence} placeholder="Report number / document / date" placeholderTextColor={BrandPalette.textMuted} />
                        <Text style={styles.label}>Validated by (food technologist or laboratory)</Text>
                        <TextInput style={styles.input} value={tName} onChangeText={setTName} placeholder="Name" placeholderTextColor={BrandPalette.textMuted} />
                        {actionError ? <Text style={[styles.stateText, { color: '#B91C1C' }]}>{actionError}</Text> : null}
                        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                          <Button
                            title="Record validated values"
                            compact
                            disabled={busy || (num(tShelf) === null && num(tMat) === null) || tEvidence.trim().length < 10 || tName.trim().length < 3}
                            onPress={() =>
                              act(
                                () => recordTemplateValidation({ templateId: t.templateId, shelfLifeDays: num(tShelf), maturationDays: num(tMat), evidenceReference: tEvidence.trim(), validatedByName: tName.trim() }),
                                'Validated values recorded'
                              )
                            }
                          />
                          <Button
                            title="Verify template"
                            compact
                            variant="secondary"
                            disabled={busy || t.shelfLifeStatus !== 'VALIDATED' || t.maturationStatus !== 'VALIDATED'}
                            onPress={() => act(() => verifyTemplate(t.templateId), 'Template verified')}
                          />
                        </View>
                        <Text style={styles.pending}>Verification needs both values validated. Verified templates become read-only.</Text>
                      </View>
                    ) : null}
                    {isOpen && !editable ? <Text style={styles.meta}>This template is {t.status.toLowerCase()} and read-only.</Text> : null}
                  </View>
                );
              })}
            </View>
          </>
        )}
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { paddingHorizontal: 18, paddingTop: 12, paddingBottom: 116 },
  notice: { gap: 4, backgroundColor: BrandPalette.white, borderWidth: 1, borderColor: '#D97706', borderRadius: Radii.xl, padding: 16, marginBottom: 16, overflow: 'hidden', position: 'relative', ...Shadows.card },
  noticeTitle: { fontFamily: Fonts.sansBold, fontSize: 13, color: '#B45309' },
  noticeSub: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary, lineHeight: 16 },
  filterRow: { gap: 8, marginBottom: 12 },
  chip: { paddingHorizontal: 13, paddingVertical: 7, borderRadius: Radii.pill, backgroundColor: BrandPalette.white, borderWidth: 1, borderColor: BrandPalette.border },
  chipActive: { backgroundColor: BrandPalette.blue, borderColor: BrandPalette.blue },
  chipText: { fontFamily: Fonts.sansMedium, fontSize: 11, color: BrandPalette.textDark },
  chipTextActive: { fontFamily: Fonts.sansBold, color: BrandPalette.white },
  stateText: { fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textSecondary, marginVertical: 8 },
  grid: { gap: 12 },
  card: { backgroundColor: BrandPalette.white, borderWidth: 1, borderColor: BrandPalette.border, borderRadius: Radii.xl, padding: 15, gap: 8, overflow: 'hidden', position: 'relative', ...Shadows.card },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  name: { fontFamily: Fonts.serif, fontSize: 17, color: BrandPalette.textDark, flex: 1 },
  meta: { fontFamily: Fonts.sans, fontSize: 11, color: BrandPalette.textSecondary },
  pending: { fontFamily: Fonts.sansBold, fontSize: 11, color: '#B45309' },
  panel: { gap: 6, borderTopWidth: 1, borderTopColor: BrandPalette.border, paddingTop: 10 },
  label: { fontFamily: Fonts.sansBold, fontSize: 11, color: BrandPalette.textDark, marginTop: 4 },
  input: { borderWidth: 1, borderColor: BrandPalette.border, borderRadius: Radii.lg, paddingHorizontal: 12, paddingVertical: 9, fontFamily: Fonts.sans, fontSize: 12, color: BrandPalette.textDark },
});
