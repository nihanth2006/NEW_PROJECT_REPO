import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { Linking, View } from 'react-native';
import { Button } from '@/components/common/Button';
import { useAppStore } from '@/store/useAppStore';
import { StatusBadge } from '@/components/common/StatusBadge';
import { EmptyState } from '@/components/common/EmptyState';
import { OpsCard, OpsCode, OpsError, OpsMuted, OpsScreen, dateTime, opsStyles } from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';

const QUALITY_TYPES = ['fssai_certificate', 'gst_certificate', 'business_registration', 'other'];

/** Quality and compliance documents the supplier actually holds on file (supplier_documents). No lot certificates or
 *  inspection records are shown unless they exist; the previous screen used invented sample records and was removed. */
export default function NewSupplierQuality() {
  const [docs, setDocs] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [certs, setCerts] = useState<{ name: string; path: string; uploadedAt: string | null; url: string | null }[]>([]);
  const [certError, setCertError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const showToast = useAppStore((s) => s.showToast);
  const load = useCallback(async () => {
    const [r, c] = await Promise.all([newSupplierOpsService.listDocumentHistory(), newSupplierOpsService.listQualityCertificates()]);
    if (r.ok) { setDocs(r.data.filter((d) => !d.superseded_at && QUALITY_TYPES.includes(d.doc_type))); setError(null); } else setError(r.error);
    if (c.ok) { setCerts(c.data); setCertError(null); } else setCertError(c.error);
  }, []);
  const upload = useCallback(async () => {
    setUploading(true);
    try {
      const r = await newSupplierOpsService.uploadQualityCertificate();
      if (r.ok) { showToast('Certificate uploaded.'); await load(); }
      else if (!('cancelled' in r)) showToast(/row-level security|policy/i.test(r.error) ? 'Only approved suppliers can upload quality certificates.' : r.error);
    } finally { setUploading(false); }
  }, [load, showToast]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  return (
    <OpsScreen title="Quality documents" onRefresh={load}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      {!error && docs.length === 0 ? <EmptyState icon="shield-checkmark-outline" title="No quality documents on file" description="FSSAI, GST, registration and other compliance documents appear here once uploaded under FPO Profile & Documents." /> : null}
      {docs.map((d) => (
        <OpsCard key={d.id}>
          <View style={opsStyles.rowGap}>
            <View style={{ flex: 1 }}><OpsCode>{String(d.doc_type).replace(/_/g, ' ')}</OpsCode></View>
            <StatusBadge label={d.verification_status} tone={d.verification_status === 'Verified' ? 'green' : d.verification_status === 'Needs Resubmission' ? 'red' : 'amber'} />
          </View>
          <OpsMuted>{d.file_name} · {dateTime(d.uploaded_at)}</OpsMuted>
        </OpsCard>
      ))}
      <OpsCode>Quality certificates</OpsCode>
      {certError ? <OpsError message={certError} onRetry={load} /> : null}
      {!certError && certs.length === 0 ? <OpsMuted>No quality certificates uploaded yet. Files are private and opened through short-lived links.</OpsMuted> : null}
      {certs.map((c) => (
        <OpsCard key={c.path} onPress={c.url ? () => { void Linking.openURL(c.url as string); } : undefined}>
          <OpsCode>{c.name}</OpsCode>
          <OpsMuted>{c.uploadedAt ? dateTime(c.uploadedAt) : 'Upload time unavailable'} · {c.url ? 'Tap to open (link expires in 10 minutes)' : 'Link unavailable'}</OpsMuted>
        </OpsCard>
      ))}
      <Button title="Upload quality certificate" variant="secondary" loading={uploading} onPress={upload} />
      <OpsMuted>Lot-level quality inspection of delivered material is recorded by the manufacturer in Material Receiving.</OpsMuted>
    </OpsScreen>
  );
}
