// PicklePro · shared order loading for Edge Functions (customer owner / admin full view).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { mapRawOrderRowToManaged } from './newCustomerOrderMapper.ts';
import type { ManagedCustomerOrder } from './newCustomerOrderRules.ts';

export function groupBy(rows: any[] | null | undefined, key: string): Map<string, any[]> {
  const out = new Map<string, any[]>();
  for (const r of rows ?? []) {
    const k = String(r[key]);
    out.set(k, [...(out.get(k) ?? []), r]);
  }
  return out;
}

/** Full order view (customer owner or admin). `client` must already be scoped (RLS user client or admin). */
export async function loadFullOrders(client: SupabaseClient, rows: any[]): Promise<ManagedCustomerOrder[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  const [oi, alloc, hist, ful] = await Promise.all([
    client.from('order_items').select('*').in('order_id', ids),
    client.from('new_batch_allocations').select('*').in('order_id', ids),
    client.from('new_order_status_history').select('*').in('order_id', ids).order('created_at', { ascending: true }),
    client.from('new_manufacturer_order_fulfillments').select('*').in('order_id', ids).order('created_at', { ascending: true }),
  ]);
  const oiBy = groupBy(oi.data, 'order_id');
  const alBy = groupBy(alloc.data, 'order_id');
  const hiBy = groupBy(hist.data, 'order_id');
  const fuBy = groupBy(ful.data, 'order_id');
  return rows.map((r) => {
    const order = mapRawOrderRowToManaged(r, {
      orderItems: oiBy.get(String(r.id)),
      allocations: alBy.get(String(r.id)),
      history: hiBy.get(String(r.id)),
      fulfillments: fuBy.get(String(r.id)),
    });
    return {
      ...order,
      // Extra, additive fields the UI can use; the existing shape is unchanged.
      awaitingPayment: Boolean(r.awaiting_payment),
      paymentExpiresAt: r.payment_expires_at ?? null,
      deliverySlotDate: r.delivery_slot_date ?? null,
      deliverySlotWindow: r.delivery_slot_window ?? null,
      cancellationReason: r.cancel_reason ?? null,
    } as ManagedCustomerOrder;
  });
}
