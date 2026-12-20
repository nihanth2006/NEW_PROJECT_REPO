import React, { useState } from 'react';
import { useRouter } from 'expo-router';
import { Button } from '@/components/common/Button';
import { OpsCard, OpsMuted, OpsRow, OpsScreen } from '@/components/common/newSupplierOpsUi';
import { useAppStore } from '@/store/useAppStore';
import { performConfirmedSignOut } from '@/services/newAuthSessionHelper';

/** Account settings: identity as signed in, and sign out. */
export default function NewSupplierSettings() {
  const router = useRouter();
  const showToast = useAppStore((s) => s.showToast);
  const clearLocalAuthSession = useAppStore((s) => s.clearLocalAuthSession);
  const user = useAppStore((s) => s.customerUser);
  const [busy, setBusy] = useState(false);
  return (
    <OpsScreen title="Settings">
      <OpsCard>
        <OpsRow label="Name" value={user?.fullName} />
        <OpsRow label="Email" value={(user as any)?.email} />
        <OpsMuted>Role and verification status can only be changed by an administrator.</OpsMuted>
      </OpsCard>
      <Button title="Sign out" variant="danger" loading={busy} onPress={async () => {
        setBusy(true);
        try { await performConfirmedSignOut({ router, clearLocalSession: clearLocalAuthSession, showToast, toastMessage: 'Signed out of your PicklePro account' }); } finally { setBusy(false); }
      }} />
    </OpsScreen>
  );
}
