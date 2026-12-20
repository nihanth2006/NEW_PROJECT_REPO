import React, { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BrandPalette, Fonts, Radii, StatusTone, WebGlassStyle } from '@/constants/theme';
import { BurgundyCanvas } from '@/components/common/BurgundyCanvas';
import { TopBar } from '@/components/common/TopBar';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { Input } from '@/components/common/Input';
import { pickLocalFileResult, uploadSupplierDocument, validateManufacturerFile } from '@/lib/supabaseStorage';
import {
  newSupplierVerificationRepository,
  type SupplierApplicationDetail,
} from '@/data/repositories/newSupplierVerificationRepository';
import {
  SUPPLIER_DOC_SLOTS,
  isEditableVerificationStatus,
  missingSupplierDocTypes,
  requiredSupplierDocTypes,
  type DbVerificationStatus,
  type SupplierDocType,
} from '@/services/newVerificationStatusRules';
import { useAppStore } from '@/store/useAppStore';

const STATUS_META: Record<
  DbVerificationStatus,
  { tone: StatusTone; label: string; headline: string; description: string; icon: keyof typeof Ionicons.glyphMap }
> = {
  DRAFT: {
    tone: 'grey',
    label: 'DRAFT',
    headline: 'Upload Verification Documents',
    description:
      'Your supplier account is created. Upload the required documents below and submit them for PicklePro Admin verification.',
    icon: 'document-outline',
  },
  PENDING: {
    tone: 'amber',
    label: 'PENDING',
    headline: 'Submitted · Pending Admin Approval',
    description:
      'Your documents were received. Supplier operations unlock automatically once an administrator approves your account.',
    icon: 'time-outline',
  },
  UNDER_REVIEW: {
    tone: 'blue',
    label: 'UNDER REVIEW',
    headline: 'Verification In Progress',
    description: 'An administrator is checking your GST, PAN, registration and bank documents.',
    icon: 'shield-checkmark-outline',
  },
  RESUBMISSION_REQUIRED: {
    tone: 'amber',
    label: 'RESUBMISSION REQUIRED',
    headline: 'Corrections Requested',
    description: 'Replace the documents flagged below and resubmit your application.',
    icon: 'document-attach-outline',
  },
  APPROVED: {
    tone: 'green',
    label: 'APPROVED',
    headline: 'Verified Supplier',
    description: 'Your supplier workspace is active.',
    icon: 'checkmark-circle',
  },
  REJECTED: {
    tone: 'red',
    label: 'REJECTED',
    headline: 'Application Rejected',
    description: 'Review the administrator reason, correct your documents and resubmit.',
    icon: 'alert-circle',
  },
  SUSPENDED: {
    tone: 'red',
    label: 'SUSPENDED',
    headline: 'Supplier Account Suspended',
    description: 'Access is temporarily restricted. Contact PicklePro compliance for reactivation.',
    icon: 'ban',
  },
};

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function SupplierVerificationStatusScreen() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const customerUser = useAppStore((s) => s.customerUser);
  const hydrateCustomerFromSupabase = useAppStore((s) => s.hydrateCustomerFromSupabase);
  const signOut = useAppStore((s) => s.signOut);

  const [detail, setDetail] = useState<SupplierApplicationDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploadingType, setUploadingType] = useState<SupplierDocType | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [gstin, setGstin] = useState('');
  const [panNumber, setPanNumber] = useState('');
  const [fssaiOrRegNo, setFssaiOrRegNo] = useState('');

  const load = useCallback(async () => {
    const res = await newSupplierVerificationRepository.fetchOwnVerificationState();
    setDetail(res.detail);
    setLoadError(res.detail ? null : res.error ?? 'Unable to load verification status');
    if (res.detail) {
      setGstin(res.detail.application.gstin);
      setPanNumber(res.detail.application.panNumber);
      setFssaiOrRegNo(res.detail.application.fssaiOrRegNo);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([load(), hydrateCustomerFromSupabase()]);
    setRefreshing(false);
  };

  const app = detail?.application;
  const status: DbVerificationStatus = app?.status ?? 'DRAFT';
  const meta = STATUS_META[status];
  const editable = isEditableVerificationStatus(status);
  const docs = detail?.documents ?? [];
  const required = requiredSupplierDocTypes(app?.supplierType ?? '');
  const missing = missingSupplierDocTypes(app?.supplierType ?? '', docs);

  const handleUpload = async (docType: SupplierDocType) => {
    setFormError(null);
    // Web: browser chooser. iOS/Android: system document picker. Both check size and the real file content.
    const pickedRes = await pickLocalFileResult('application/pdf,image/jpeg,image/png,image/webp');
    if (pickedRes.error) {
      setFormError(pickedRes.error);
      return;
    }
    const picked = pickedRes.file;
    if (!picked) return;
    const invalid = validateManufacturerFile({ name: picked.name, mimeType: picked.mimeType, size: picked.size });
    if (invalid) {
      setFormError(invalid);
      return;
    }
    setUploadingType(docType);
    try {
      const uploaded = await uploadSupplierDocument({
        docType,
        file: picked.blob,
        fileName: picked.name,
        mimeType: picked.mimeType,
      });
      if (uploaded.error || !uploaded.data) {
        setFormError(uploaded.error ?? 'Upload failed');
        return;
      }
      const saved = await newSupplierVerificationRepository.saveDocumentRecord({
        docType,
        fileName: uploaded.data.fileName,
        mimeType: uploaded.data.mimeType,
        fileSizeBytes: uploaded.data.sizeBytes,
        storagePath: uploaded.data.path,
      });
      if (saved.error) {
        setFormError(saved.error);
        return;
      }
      showToast(`${picked.name} uploaded securely`);
      await load();
    } finally {
      setUploadingType(null);
    }
  };

  const handleView = async (storagePath: string) => {
    const res = await newSupplierVerificationRepository.getOwnSignedDocUrl(storagePath);
    if (!res.url) {
      showToast(res.error ?? 'Unable to open document');
      return;
    }
    if (Platform.OS === 'web' && typeof window !== 'undefined') window.open(res.url, '_blank');
    else void Linking.openURL(res.url);
  };

  const handleSubmit = async () => {
    setFormError(null);
    if (missing.length > 0) {
      const labels = missing.map((t) => SUPPLIER_DOC_SLOTS.find((s) => s.type === t)?.label ?? t);
      setFormError(`Upload required document(s): ${labels.join(', ')}`);
      return;
    }
    setBusy(true);
    try {
      const saved = await newSupplierVerificationRepository.saveOwnDetails({ gstin, panNumber, fssaiOrRegNo });
      if (saved.error) {
        setFormError(saved.error);
        return;
      }
      const res = await newSupplierVerificationRepository.submitApplication();
      if (res.error) {
        setFormError(res.error);
        return;
      }
      showToast('Supplier documents submitted for Admin verification');
      await Promise.all([load(), hydrateCustomerFromSupabase()]);
    } finally {
      setBusy(false);
    }
  };

  const initials = (app?.orgName || customerUser?.fullName || 'FP').slice(0, 2).toUpperCase();

  return (
    <BurgundyCanvas>
      <TopBar title="Supplier Verification" showBack={status === 'APPROVED'} avatarText={initials} />
      <ScrollView
        contentContainerStyle={styles.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.card}>
          <View style={styles.bannerTop}>
            <Ionicons name={meta.icon} size={24} color={BrandPalette.emerald} />
            <View style={{ flex: 1 }}>
              <StatusBadge label={meta.label} tone={meta.tone} />
              <Text style={styles.headline}>{meta.headline}</Text>
            </View>
          </View>
          <Text style={styles.body}>{meta.description}</Text>
          <View style={styles.actions}>
            <Button title="Refresh status" variant="secondary" compact loading={refreshing} onPress={handleRefresh} />
            {status === 'APPROVED' && (
              <Button title="Open workspace" compact onPress={() => router.replace('/supplier/(tabs)')} />
            )}
          </View>
        </View>

        {Boolean(loadError) && (
          <View style={[styles.card, styles.alertCard]}>
            <Text style={styles.alertTitle}>Unable to load your application</Text>
            <Text style={styles.body}>{loadError}</Text>
          </View>
        )}

        {Boolean(app?.rejectionReason) && (
          <View style={[styles.card, styles.alertCard]}>
            <Text style={styles.alertTitle}>Administrator Feedback / Rejection Reason</Text>
            <Text style={styles.body}>{app?.rejectionReason}</Text>
          </View>
        )}
        {Boolean(app?.requestedDocsNote) && (
          <View style={[styles.card, styles.warnCard]}>
            <Text style={styles.warnTitle}>Requested Corrections</Text>
            <Text style={styles.body}>{app?.requestedDocsNote}</Text>
          </View>
        )}

        {app && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Registration Summary</Text>
            {[
              ['Organisation', app.orgName],
              ['Supplier Type', app.supplierType],
              ['Contact', `${app.contactPerson} · ${app.mobile}`],
              ['Aadhaar', app.aadhaarLast4 ? `XXXX XXXX ${app.aadhaarLast4}` : '—'],
              ['Bank', `${app.bankName} · ****${app.accountNumber.slice(-4)} · ${app.ifscCode}`],
              ['Submitted At', formatDateTime(app.submittedAt)],
              ['Last Reviewed', formatDateTime(app.reviewedAt)],
            ].map(([k, v]) => (
              <View key={k} style={styles.row}>
                <Text style={styles.lbl}>{k}</Text>
                <Text style={styles.val}>{v}</Text>
              </View>
            ))}
          </View>
        )}

        {app && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Business Identifiers</Text>
            <Input label="GSTIN (if registered)" value={gstin} onChangeText={setGstin} autoCapitalize="characters" editable={editable} />
            <Input label="PAN" value={panNumber} onChangeText={setPanNumber} autoCapitalize="characters" editable={editable} />
            <Input
              label="FSSAI / Registration No. (if applicable)"
              value={fssaiOrRegNo}
              onChangeText={setFssaiOrRegNo}
              editable={editable}
            />
          </View>
        )}

        {app && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Verification Documents</Text>
            <Text style={styles.hint}>PDF, JPG, PNG or WEBP · max 10 MB · stored privately</Text>
            {SUPPLIER_DOC_SLOTS.map((slot) => {
              const doc = docs.find((d) => d.docType === slot.type);
              const isRequired = required.includes(slot.type);
              return (
                <View key={slot.type} style={styles.docRow}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.docName}>
                      {slot.label}
                      {isRequired ? ' *' : ''}
                    </Text>
                    <Text style={styles.hint}>{doc ? doc.fileName : slot.hint}</Text>
                    {Boolean(doc?.adminNote) && <Text style={styles.docNote}>Admin: {doc?.adminNote}</Text>}
                  </View>
                  <View style={styles.docActions}>
                    {doc && (
                      <StatusBadge
                        label={doc.verificationStatus}
                        tone={
                          doc.verificationStatus === 'Verified'
                            ? 'green'
                            : doc.verificationStatus === 'Needs Resubmission'
                            ? 'red'
                            : 'blue'
                        }
                      />
                    )}
                    <View style={styles.docButtons}>
                      {doc && <Button title="View" variant="ghost" compact onPress={() => handleView(doc.storagePath)} />}
                      {editable && (
                        <Button
                          title={doc ? 'Replace' : 'Upload'}
                          variant="secondary"
                          compact
                          loading={uploadingType === slot.type}
                          onPress={() => handleUpload(slot.type)}
                        />
                      )}
                    </View>
                  </View>
                </View>
              );
            })}
            {Boolean(formError) && <Text style={styles.error}>{formError}</Text>}
            {editable && (
              <Button
                title={status === 'DRAFT' ? 'Submit for verification' : 'Resubmit for verification'}
                fullWidth
                loading={busy}
                onPress={handleSubmit}
              />
            )}
          </View>
        )}

        {(detail?.auditLogs.length ?? 0) > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Verification Activity Timeline</Text>
            {detail?.auditLogs.map((log) => (
              <View key={log.id} style={styles.auditRow}>
                <View style={styles.auditHead}>
                  <Text style={styles.docName}>{log.action}</Text>
                  <Text style={styles.hint}>{formatDateTime(log.createdAt)}</Text>
                </View>
                <Text style={styles.auditMeta}>
                  {log.actorRole === 'admin' ? `PicklePro Admin · ${log.actorName}` : 'Supplier'}
                  {log.toStatus ? ` · Status → ${log.toStatus.replace(/_/g, ' ')}` : ''}
                </Text>
                {Boolean(log.note) && <Text style={styles.hint}>{log.note}</Text>}
              </View>
            ))}
          </View>
        )}

        <Button
          title="Sign out"
          variant="secondary"
          fullWidth
          onPress={() => {
            signOut();
            router.replace('/auth/login');
          }}
          style={{ marginTop: 14 }}
        />
      </ScrollView>
    </BurgundyCanvas>
  );
}

const styles = StyleSheet.create({
  scroll: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingHorizontal: 18, paddingBottom: 36, paddingTop: 14, gap: 12 },
  card: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 253, 247, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(229, 231, 235, 0.92)',
    borderRadius: 22,
    padding: 15,
    gap: 8,
    ...WebGlassStyle.elevated(22),
  },
  alertCard: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  warnCard: { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' },
  alertTitle: { fontFamily: Fonts.sansBold, fontSize: 12, color: '#B91C1C' },
  warnTitle: { fontFamily: Fonts.sansBold, fontSize: 12, color: '#B45309' },
  bannerTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  headline: { fontFamily: Fonts.serif, fontSize: 22, color: BrandPalette.darkText, marginTop: 4 },
  body: { fontFamily: Fonts.sans, fontSize: 12, lineHeight: 18, color: '#4B5563' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  cardTitle: { fontFamily: Fonts.sansBold, fontSize: 13.5, color: BrandPalette.darkText },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(229, 231, 235, 0.92)',
  },
  lbl: { fontFamily: Fonts.sans, fontSize: 12, color: '#6B7280' },
  val: { fontFamily: Fonts.sansSemiBold, fontSize: 12, color: BrandPalette.darkText, textAlign: 'right', flex: 1, marginLeft: 12 },
  hint: { fontFamily: Fonts.sans, fontSize: 11, color: '#6B7280' },
  docRow: {
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(229, 231, 235, 0.92)',
  },
  docName: { fontFamily: Fonts.sansBold, fontSize: 12, color: BrandPalette.darkText },
  docNote: { fontFamily: Fonts.sansMedium, fontSize: 11, color: '#B91C1C' },
  docActions: { alignItems: 'flex-end', gap: 6 },
  docButtons: { flexDirection: 'row', gap: 6 },
  error: { fontFamily: Fonts.sansMedium, fontSize: 12, color: '#B91C1C' },
  auditRow: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(229, 231, 235, 0.92)', gap: 2 },
  auditHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  auditMeta: { fontFamily: Fonts.sansMedium, fontSize: 11, color: BrandPalette.emerald },
});
