// Product -> manufacturer assignment (super admin) backed by Supabase RPCs from new_mapping_01.
// Authorization is enforced server-side (is_super_admin); this client only displays what the server returns.
// The customer-facing `maker` field is returned separately and is never written by assignment.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

export interface MappingRow {
  productId: string;
  productName: string;
  categoryId: string;
  customerFacingMaker: string;
  isActive: boolean;
  manufacturerId: string | null;
  manufacturerName: string | null;
  manufacturerStatus: string | null;
  assignedAt: string | null;
  notes: string;
  templateStatus: string | null;
  recipeStatus: string | null;
  finishedJars: number;
}

export interface ManufacturerOption {
  manufacturerId: string;
  companyName: string;
  city: string;
  state: string;
  assignedProducts: number;
}

export interface MappingHistoryRow {
  id: number;
  productId: string;
  productName: string;
  action: 'ASSIGNED' | 'REASSIGNED' | 'REMOVED' | 'NOTES_CHANGED';
  fromManufacturer: string | null;
  toManufacturer: string | null;
  notes: string;
  reason: string;
  changedAt: string;
}

function client() {
  if (!supabase) throw new Error('Backend is not configured.');
  return supabase;
}

export async function loadMappingOverview(): Promise<{ rows: MappingRow[]; manufacturers: ManufacturerOption[] }> {
  const sb = client();
  const [ov, opts] = await Promise.all([sb.rpc('new_admin_mapping_overview'), sb.rpc('new_admin_manufacturer_options')]);
  if (ov.error) throw new Error(ov.error.message);
  if (opts.error) throw new Error(opts.error.message);
  return {
    rows: (ov.data ?? []).map((r: any): MappingRow => ({
      productId: r.product_id,
      productName: r.product_name,
      categoryId: r.category_id,
      customerFacingMaker: r.customer_facing_maker ?? '',
      isActive: !!r.is_active,
      manufacturerId: r.manufacturer_id,
      manufacturerName: r.manufacturer_name,
      manufacturerStatus: r.manufacturer_status,
      assignedAt: r.assigned_at,
      notes: r.notes ?? '',
      templateStatus: r.template_status,
      recipeStatus: r.recipe_status,
      finishedJars: Number(r.finished_jars ?? 0),
    })),
    manufacturers: (opts.data ?? []).map((m: any): ManufacturerOption => ({
      manufacturerId: m.manufacturer_id,
      companyName: m.company_name,
      city: m.city,
      state: m.state,
      assignedProducts: Number(m.assigned_products ?? 0),
    })),
  };
}

export async function loadMappingHistory(productId?: string): Promise<MappingHistoryRow[]> {
  const { data, error } = await client().rpc('new_admin_mapping_history', { p_product_id: productId ?? null, p_limit: 100 });
  if (error) throw new Error(error.message);
  return (data ?? []).map((h: any): MappingHistoryRow => ({
    id: Number(h.id),
    productId: h.product_id,
    productName: h.product_name ?? h.product_id,
    action: h.action,
    fromManufacturer: h.from_manufacturer,
    toManufacturer: h.to_manufacturer,
    notes: h.notes ?? '',
    reason: h.reason ?? '',
    changedAt: h.changed_at,
  }));
}

/** Throws the server's real message on refusal (e.g. unapproved manufacturer, open orders). */
export async function assignProduct(productId: string, manufacturerId: string, notes: string, reason: string): Promise<void> {
  const { error } = await client().rpc('new_admin_assign_product', {
    p_product_id: productId,
    p_manufacturer_id: manufacturerId,
    p_notes: notes,
    p_reason: reason,
  });
  if (error) throw new Error(error.message);
}

export async function unassignProduct(productId: string, reason: string): Promise<void> {
  const { error } = await client().rpc('new_admin_unassign_product', { p_product_id: productId, p_reason: reason });
  if (error) throw new Error(error.message);
}

export function useProductMapping() {
  const [rows, setRows] = useState<MappingRow[]>([]);
  const [manufacturers, setManufacturers] = useState<ManufacturerOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await loadMappingOverview();
      setRows(res.rows);
      setManufacturers(res.manufacturers);
    } catch (e: any) {
      setError(e?.message ?? 'Unable to load product assignments.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return { rows, manufacturers, loading, error, refresh };
}
