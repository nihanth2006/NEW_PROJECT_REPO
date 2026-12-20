// Supplier Realtime subscriptions. Scoped to the signed-in supplier's own rows; RLS also applies server-side.
// Business Chat has its own Realtime implementation (services/newBusinessChatService.ts) and is not duplicated here.
import { createUniqueRealtimeTopic, supabase } from '@/lib/supabase';
import {
  buildSupplierRealtimeSpecs,
  type SupplierRealtimeSource,
  type SupplierRealtimeStatus,
} from './newSupplierRealtimeRules';

export type { SupplierRealtimeSource, SupplierRealtimeSpec, SupplierRealtimeStatus } from './newSupplierRealtimeRules';
export { buildSupplierRealtimeSpecs } from './newSupplierRealtimeRules';

/**
 * Subscribe to supplier-scoped changes. `onChange` fires with the source that changed; the caller reloads.
 * `onStatus` reports connection state so the UI can show errors and retry. Returns a cleanup function.
 */
export function subscribeSupplierChanges(
  userId: string | null | undefined,
  onChange: (source: SupplierRealtimeSource) => void,
  onStatus?: (status: SupplierRealtimeStatus) => void,
  sources?: SupplierRealtimeSource[]
): () => void {
  const specs = buildSupplierRealtimeSpecs(userId, sources);
  if (!supabase || specs.length === 0) return () => {};

  const channel = supabase.channel(createUniqueRealtimeTopic(`supplier-ops-${userId}`));
  for (const spec of specs) {
    channel.on(
      'postgres_changes' as any,
      spec.filter ? { event: '*', schema: 'public', table: spec.table, filter: spec.filter } : { event: '*', schema: 'public', table: spec.table },
      () => onChange(spec.source)
    );
  }
  channel.subscribe((status: string) => {
    if (onStatus) onStatus(status as SupplierRealtimeStatus);
  });

  return () => {
    void supabase?.removeChannel(channel);
  };
}
