import React, { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { OpsCard, OpsCode, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, dateTime, opsStyles } from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';

const DOC_TONE: Record<string, 'green' | 'amber' | 'red'> = { Verified: 'green', Uploaded: 'amber', 'Needs Resubmission': 'red' };

/** FPO / organisation profile, registration details, current documents and the full document verification history. */
export default function NewFpoProfile() {
  const router = useRouter();
  const [profile, setProfile] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [p, h] = await Promise.all([newSupplierOpsService.getProfile(), newSupplierOpsService.listDocumentHistory()]);
    if (!p.ok) { setError(p.error); return; }
    setError(null); setProfile(p.data.profile);
    if (h.ok) setHistory(h.data);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  if (error) return <OpsScreen title="FPO profile"><OpsError message={error} onRetry={load} /></OpsScreen>;
  if (!profile) return <OpsScreen title="FPO profile"><OpsMuted>Loading…</OpsMuted></OpsScreen>;
  const current = history.filter((d) => !d.superseded_at);
  const old = history.filter((d) => d.superseded_at);
  return (
    <OpsScreen title="FPO profile & documents" onRefresh={load}>
      <OpsCard>
        <OpsTitle>{profile.org_name}</OpsTitle>
        <OpsRow label="Organisation type" value={profile.supplier_type} />
        <OpsRow label="Registration no. (FSSAI / reg.)" value={profile.fssai_or_reg_no} />
        <OpsRow label="GSTIN" value={profile.gstin} />
        <OpsRow label="Authorised representative" value={profile.contact_person} />
        <OpsRow label="Contact" value={[profile.mobile, profile.email].filter(Boolean).join(' · ')} />
        <OpsRow label="Address" value={[profile.city, profile.district, profile.state, profile.pin_code].filter(Boolean).join(', ')} />
        <OpsRow label="Verification status" value={String(profile.verification_status).replace(/_/g, ' ')} />
      </OpsCard>
      <OpsH>Current documents ({current.length})</OpsH>
      {current.length === 0 ? <OpsMuted>No documents uploaded yet.</OpsMuted> : null}
      {current.map((d) => (
        <OpsCard key={d.id}>
          <View style={opsStyles.rowGap}>
            <View style={{ flex: 1 }}><OpsCode>{String(d.doc_type).replace(/_/g, ' ')}</OpsCode></View>
            <StatusBadge label={d.verification_status} tone={DOC_TONE[d.verification_status] ?? 'amber'} />
          </View>
          <OpsMuted>{d.file_name} · uploaded {dateTime(d.uploaded_at)}</OpsMuted>
          {d.admin_note ? <OpsMuted>Admin note: {d.admin_note}</OpsMuted> : null}
        </OpsCard>
      ))}
      <OpsH>Document verification history ({history.length})</OpsH>
      {history.map((d) => (
        <OpsMuted key={`h${d.id}`}>
          {dateTime(d.uploaded_at)} · {String(d.doc_type).replace(/_/g, ' ')} · {d.verification_status}{d.reviewed_at ? ` (reviewed ${dateTime(d.reviewed_at)})` : ''}{d.superseded_at ? ' · replaced' : ''}
        </OpsMuted>
      ))}
      {old.length === 0 && history.length === 0 ? <OpsMuted>No history yet.</OpsMuted> : null}
      <Button title="Upload or replace documents" onPress={() => router.push('/supplier/newVerificationStatus' as any)} />
    </OpsScreen>
  );
}
