import React, { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { EmptyState } from '@/components/common/EmptyState';
import { OpsCard, OpsCode, OpsError, OpsMuted, OpsScreen, dateTime } from '@/components/common/newSupplierOpsUi';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';

/** Audit trail of supplier operations (supplier_audit_logs, RLS: own rows). */
export default function NewSupplierAuditLogs() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof newSupplierOpsService.listAuditLogs>> extends { ok: true; data: infer D } ? D : never[]>([] as any);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await newSupplierOpsService.listAuditLogs();
    if (r.ok) { setRows(r.data as any); setError(null); } else setError(r.error);
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const list = rows as { id: string; action: string; fromStatus: string | null; toStatus: string | null; note: string; actorRole: string; createdAt: string }[];
  return (
    <OpsScreen title="Audit logs" onRefresh={load}>
      {error ? <OpsError message={error} onRetry={load} /> : null}
      {!error && list.length === 0 ? <EmptyState icon="list-outline" title="No audit entries yet" description="Shipments, invoices, stock transfers, orders and verification changes are recorded here." /> : null}
      {list.map((l) => (
        <OpsCard key={l.id}>
          <OpsCode>{l.action.replace(/_/g, ' ')}</OpsCode>
          <OpsMuted>{dateTime(l.createdAt)} · {l.actorRole}</OpsMuted>
          {(l.fromStatus || l.toStatus) ? <OpsMuted>{[l.fromStatus, l.toStatus].filter(Boolean).join(' → ')}</OpsMuted> : null}
          {l.note ? <OpsMuted>{l.note}</OpsMuted> : null}
        </OpsCard>
      ))}
    </OpsScreen>
  );
}
