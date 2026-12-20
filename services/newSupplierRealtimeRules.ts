// Pure rules for supplier Realtime subscriptions (no Supabase client import, so they are unit-testable).

export type SupplierRealtimeSource = 'orders' | 'offers' | 'notifications';

export interface SupplierRealtimeSpec {
  table: 'new_purchase_orders' | 'new_open_request_offers' | 'notifications';
  column: 'supplier_user_id' | 'user_id';
  source: SupplierRealtimeSource;
  filter: string;
}

export type SupplierRealtimeStatus = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Filters for the supplier's own purchase orders, offers and notifications. Empty when the id is not a valid UUID. */
export function buildSupplierRealtimeSpecs(userId: string | null | undefined): SupplierRealtimeSpec[] {
  if (!userId || !UUID_RE.test(userId)) return [];
  return [
    { table: 'new_purchase_orders', column: 'supplier_user_id', source: 'orders', filter: `supplier_user_id=eq.${userId}` },
    { table: 'new_open_request_offers', column: 'supplier_user_id', source: 'offers', filter: `supplier_user_id=eq.${userId}` },
    { table: 'notifications', column: 'user_id', source: 'notifications', filter: `user_id=eq.${userId}` },
  ];
}
