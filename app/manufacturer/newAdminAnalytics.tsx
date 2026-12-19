import React from 'react';
import { NewAnalyticsDashboard } from '@/components/analytics/newAnalyticsDashboard';
import { newAnalytics } from '@/services/newAnalyticsService';
import { adminView } from '@/services/newAnalyticsViewModels';
import { canViewAnalytics } from '@/services/newAnalyticsAccess';
import { useAppStore } from '@/store/useAppStore';

/** Platform analytics for Super Admin only. Verification admins and all other roles are refused here and by the database function. */
export default function NewAdminAnalyticsScreen() {
  const customerUser = useAppStore((s) => s.customerUser);
  const allowed = canViewAnalytics('admin', { signedIn: Boolean(customerUser?.id), roles: [], isSuperAdmin: Boolean((customerUser as any)?.isSuperAdmin) });
  return (
    <NewAnalyticsDashboard
      title="Platform Analytics" avatarText="PA" filePrefix="picklepro_platform_analytics"
      allowed={allowed} deniedMessage="Platform analytics are available to Super Admins only."
      load={newAnalytics.admin} buildView={adminView}
      emptyTitle="No platform activity in this period" emptyDescription="Users, orders, sales and verification activity will appear here as they occur."
    />
  );
}
