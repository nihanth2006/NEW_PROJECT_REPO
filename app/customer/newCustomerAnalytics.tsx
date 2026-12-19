import React from 'react';
import { NewAnalyticsDashboard } from '@/components/analytics/newAnalyticsDashboard';
import { newAnalytics } from '@/services/newAnalyticsService';
import { customerView } from '@/services/newAnalyticsViewModels';
import { canViewAnalytics } from '@/services/newAnalyticsAccess';
import { useAppStore } from '@/store/useAppStore';

/** Customer analytics: the signed-in customer's own orders, wishlist, deliveries, taste and complaints only. */
export default function NewCustomerAnalyticsScreen() {
  const customerUser = useAppStore((s) => s.customerUser);
  const allowed = canViewAnalytics('customer', { signedIn: Boolean(customerUser?.id), roles: [] });
  return (
    <NewAnalyticsDashboard
      title="My Insights" avatarText="MI" filePrefix="picklepro_my_insights"
      allowed={allowed} deniedMessage="Please sign in to see your order insights."
      load={newAnalytics.customer} buildView={customerView}
      emptyTitle="No orders in this period" emptyDescription="Your order history, favourite pickles and delivery history will appear here after you place orders."
    />
  );
}
