import React, { useCallback, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import { View } from 'react-native';
import { StatusBadge } from '@/components/common/StatusBadge';
import { Button } from '@/components/common/Button';
import { OpsCard, OpsError, OpsH, OpsMuted, OpsRow, OpsScreen, OpsTitle, opsStyles } from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';

const mask = (v?: string | null) => (v && v.length > 4 ? `${'•'.repeat(v.length - 4)}${v.slice(-4)}` : v ? '••••' : '');

/** Supplier profile from supplier_profiles (RLS: own row). Bank and tax identifiers are masked on screen. */
export default function NewSupplierProfile() {
  const router = useRouter();
  const [data, setData] = useState<{ profile: any; documents: any[]; godowns: any[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await newSupplierOpsService.getProfile();
    if (r.ok) { setData(r.data); setError(null); } else setError(r.error);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  if (error) return <OpsScreen title="Supplier profile"><OpsError message={error} onRetry={load} /></OpsScreen>;
  if (!data) return <OpsScreen title="Supplier profile"><OpsMuted>Loading…</OpsMuted></OpsScreen>;
  const p = data.profile;
  const status = String(p.verification_status);
  return (
    <OpsScreen title="Supplier profile" onRefresh={load}>
      <OpsCard>
        <View style={opsStyles.rowGap}>
          <View style={{ flex: 1 }}><OpsTitle>{p.org_name || 'Supplier'}</OpsTitle></View>
          <StatusBadge label={status.replace(/_/g, ' ')} tone={status === 'APPROVED' ? 'green' : ['REJECTED', 'SUSPENDED'].includes(status) ? 'red' : 'amber'} />
        </View>
        <OpsRow label="Supplier type" value={p.supplier_type} />
        <OpsRow label="Contact person" value={p.contact_person} />
        <OpsRow label="Email" value={p.email} />
        <OpsRow label="Mobile" value={p.mobile} />
        <OpsRow label="Address" value={[p.city, p.district, p.state, p.pin_code].filter(Boolean).join(', ')} />
        {p.rejection_reason ? <OpsMuted>Reason: {p.rejection_reason}</OpsMuted> : null}
        {p.requested_docs_note ? <OpsMuted>Admin request: {p.requested_docs_note}</OpsMuted> : null}
      </OpsCard>
      <OpsH>Business details</OpsH>
      <OpsCard>
        <OpsRow label="GSTIN" value={p.gstin} />
        <OpsRow label="PAN" value={mask(p.pan_number)} />
        <OpsRow label="FSSAI / registration no." value={p.fssai_or_reg_no} />
      </OpsCard>
      <OpsH>Bank details</OpsH>
      <OpsCard>
        <OpsRow label="Account holder" value={p.account_holder_name} />
        <OpsRow label="Bank / branch" value={[p.bank_name, p.branch_name].filter(Boolean).join(' · ')} />
        <OpsRow label="Account number" value={mask(p.account_number)} />
        <OpsRow label="IFSC" value={p.ifsc_code} />
      </OpsCard>
      <OpsH>Registered godowns ({data.godowns.length})</OpsH>
      {data.godowns.length === 0 ? <OpsMuted>No godowns registered yet.</OpsMuted> : data.godowns.map((g) => (
        <OpsMuted key={g.id}>{g.godown_name} · {[g.city, g.state].filter(Boolean).join(', ')}{g.is_active ? '' : ' · inactive'}</OpsMuted>
      ))}
      <Button title="Update details and documents" onPress={() => router.push('/supplier/newVerificationStatus' as any)} />
    </OpsScreen>
  );
}
