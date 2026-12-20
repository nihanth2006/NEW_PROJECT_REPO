import React from 'react';
import { NewAnalyticsDashboard } from '@/components/analytics/newAnalyticsDashboard';
import { newAnalytics } from '@/services/newAnalyticsService';
import { supplierView } from '@/services/newAnalyticsViewModels';
import { canViewAnalytics } from '@/services/newAnalyticsAccess';
import { useAppStore } from '@/store/useAppStore';

/** Supplier analytics: own records only (the database function derives the supplier from the session). */
export default function SupplierAnalyticsScreen() {
  const customerUser = useAppStore((s) => s.customerUser);
  const supplierProfile = useAppStore((s) => s.supplierProfile);
  const roles = useAppStore((s) => s.authorizedRoles) as string[] | undefined;
  const allowed = canViewAnalytics('supplier', {
    signedIn: Boolean(customerUser?.id),
    roles: (roles?.length ? roles : (customerUser as any)?.authorizedRoles ?? []) as string[],
    supplierApproved: supplierProfile?.applicationStatus === 'Approved' || /approved/i.test(String(supplierProfile?.applicationStatus ?? '')),
  });
  return (
    <NewAnalyticsDashboard
      title="Supplier Analytics" avatarText="SA" filePrefix="picklepro_supplier_analytics"
      allowed={allowed} deniedMessage="Analytics are available to approved suppliers once verification is complete."
      load={newAnalytics.supplier} buildView={supplierView}
      emptyTitle="No supplier activity in this period" emptyDescription="Requests, quotations, purchase orders and stock will appear here once they exist. Nothing is estimated."
    />
  );
}
