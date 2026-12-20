// Pure rules for supplier Realtime subscriptions (no Supabase client import, so they are unit-testable).

export type SupplierRealtimeSource = 'orders' | 'offers' | 'notifications' | 'requests' | 'requirements' | 'shipments';

export interface SupplierRealtimeSpec {
  table:
    | 'new_purchase_orders'
    | 'new_open_request_offers'
    | 'notifications'
    | 'new_open_requests'
    | 'new_manufacturer_requirements'
    | 'new_shipments';
  column: 'supplier_user_id' | 'user_id' | null;
  source: SupplierRealtimeSource;
  /** Row filter; null for open requests, which are broadcast to every approved supplier and limited by RLS. */
  filter: string | null;
}

export type SupplierRealtimeStatus = 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALL_SOURCES: SupplierRealtimeSource[] = ['orders', 'offers', 'notifications', 'requests', 'requirements', 'shipments'];

/** Specs for the supplier's own rows. Empty when the id is not a valid UUID. `sources` narrows the subscription. */
export function buildSupplierRealtimeSpecs(
  userId: string | null | undefined,
  sources: SupplierRealtimeSource[] = ['orders', 'offers', 'notifications'],
): SupplierRealtimeSpec[] {
  if (!userId || !UUID_RE.test(userId)) return [];
  const own = (table: SupplierRealtimeSpec['table'], source: SupplierRealtimeSource): SupplierRealtimeSpec =>
    ({ table, column: 'supplier_user_id', source, filter: `supplier_user_id=eq.${userId}` });
  const all: SupplierRealtimeSpec[] = [
    own('new_purchase_orders', 'orders'),
    own('new_open_request_offers', 'offers'),
    { table: 'notifications', column: 'user_id', source: 'notifications', filter: `user_id=eq.${userId}` },
    { table: 'new_open_requests', column: null, source: 'requests', filter: null },
    own('new_manufacturer_requirements', 'requirements'),
    own('new_shipments', 'shipments'),
  ];
  const wanted = new Set(sources.filter((s) => ALL_SOURCES.includes(s)));
  return all.filter((s) => wanted.has(s.source));
}
