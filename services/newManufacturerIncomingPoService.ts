import { supabase } from '@/lib/supabase';
import type { SupplierOrder } from '@/types';

// Maps live new_purchase_orders status to the SupplierOrder status vocabulary the
// demand-forecasting engine uses. CANCELLED / unmapped statuses are excluded.
const PO_STATUS_TO_ORDER_STATUS: Record<string, SupplierOrder['status']> = {
  AWAITING_PAYMENT: 'NEW',
  CONFIRMED: 'CONFIRMED',
  DISPATCHED: 'DISPATCHED',
  PARTIALLY_RECEIVED: 'DISPATCHED',
  RECEIVED: 'COMPLETED',
  CLOSED: 'COMPLETED',
};

// Quantities are converted to kg. Units without a fixed kg conversion are skipped.
const UNIT_TO_KG: Record<string, number> = { kg: 1, quintal: 100 };

/**
 * Loads the signed-in manufacturer's purchase orders from new_purchase_orders
 * (RLS limits rows to the manufacturer's own orders). Used as the incoming-supply
 * input for demand forecasting. Returns [] when there is no session.
 */
export async function loadManufacturerIncomingSupplierOrders(): Promise<SupplierOrder[]> {
  if (!supabase) return [];
  const { data: userRes } = await supabase.auth.getUser();
  const uid = userRes.user?.id;
  if (!uid) return [];

  const { data, error } = await supabase
    .from('new_purchase_orders')
    .select('id, manufacturer_name, supplier_user_id, supplier_name, material_name, quality_grade, quantity, unit, price_per_unit, total_amount, payment_terms, status, expected_delivery_date, delivery_location, created_at, requirement_id')
    .eq('manufacturer_user_id', uid);
  if (error) throw new Error(error.message);

  const orders: SupplierOrder[] = [];
  for (const r of data ?? []) {
    const status = PO_STATUS_TO_ORDER_STATUS[String(r.status)];
    const factor = UNIT_TO_KG[String(r.unit ?? '').toLowerCase()];
    if (!status || factor === undefined) continue;
    orders.push({
      id: String(r.id),
      ownerId: uid,
      fpoId: r.supplier_user_id ?? undefined,
      fpoName: r.supplier_name ?? undefined,
      requestId: r.requirement_id ?? undefined,
      manufacturerName: r.manufacturer_name ?? '',
      address: r.delivery_location ?? '',
      createdDate: String(r.created_at ?? '').slice(0, 10),
      deliveryBy: r.expected_delivery_date ?? '',
      ingredientName: String(r.material_name ?? ''),
      grade: r.quality_grade ?? '',
      lotId: '',
      quantityKg: Number(r.quantity ?? 0) * factor,
      unit: 'kg',
      pricePerKg: Number(r.price_per_unit ?? 0) / factor,
      deliveryCharge: 0,
      totalValue: Number(r.total_amount ?? 0),
      paymentTerms: r.payment_terms ?? '',
      status,
      image: '',
    });
  }
  return orders;
}
