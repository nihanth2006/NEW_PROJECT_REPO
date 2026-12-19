import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { View } from 'react-native';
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
  const load = useCallback(async () => {
    const r = await newSupplierOpsService.listDocumentHistory();
    if (r.ok) { setDocs(r.data.filter((d) => !d.superseded_at && QUALITY_TYPES.includes(d.doc_type))); setError(null); } else setError(r.error);
  }, []);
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
      <OpsMuted>Lot-level quality inspection of delivered material is recorded by the manufacturer in Material Receiving.</OpsMuted>
    </OpsScreen>
  );
}
