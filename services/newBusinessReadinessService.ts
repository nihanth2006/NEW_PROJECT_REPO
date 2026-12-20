// Business-data setup access. Reads and writes go through database RPCs/RLS; authorization is enforced server-side.
import { supabase } from '@/lib/supabase';
import { mapReadinessProduct, NewCostBasis, NewCostKind, NewReadinessProduct } from '@/services/newReadinessModel';

function client() {
  if (!supabase) throw new Error('Backend is not configured.');
  return supabase;
}

export interface NewCostInputRow {
  id: string; productId: string; costKind: NewCostKind; sizeLabel: string; basis: NewCostBasis; version: number; amountInr: number;
  evidenceReference: string; status: 'PENDING_VALIDATION' | 'APPROVED' | 'REJECTED'; enteredBy: string; enteredAt: string;
  reviewedAt: string | null; reviewNote: string | null;
}

export async function loadReadiness(): Promise<{ summary: Record<string, number>; products: NewReadinessProduct[] }> {
  const { data, error } = await client().rpc('new_admin_product_readiness');
  if (error) throw new Error(error.message);
  return { summary: data?.summary ?? {}, products: (data?.products ?? []).map(mapReadinessProduct) };
}

export async function listCostInputs(productId: string): Promise<NewCostInputRow[]> {
  const { data, error } = await client().from('new_product_cost_inputs').select('*').eq('product_id', productId)
    .order('cost_kind').order('size_label').order('version', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    id: r.id, productId: r.product_id, costKind: r.cost_kind, sizeLabel: r.size_label, basis: r.basis, version: r.version, amountInr: Number(r.amount_inr),
    evidenceReference: r.evidence_reference, status: r.status, enteredBy: r.entered_by, enteredAt: r.entered_at, reviewedAt: r.reviewed_at, reviewNote: r.review_note,
  }));
}

export async function listAssignedProducts(): Promise<{ productId: string; productName: string }[]> {
  const sb = client();
  const { data: map, error } = await sb.from('new_product_manufacturer_map').select('product_id').not('manufacturer_id', 'is', null);
  if (error) throw new Error(error.message);
  const ids = (map ?? []).map((m: any) => m.product_id);
  if (ids.length === 0) return [];
  const { data: prods, error: e2 } = await sb.from('customer_products').select('id,name').in('id', ids).order('name');
  if (e2) throw new Error(e2.message);
  return (prods ?? []).map((p: any) => ({ productId: p.id, productName: p.name }));
}

export async function saveCostInput(a: { productId: string; costKind: NewCostKind; sizeLabel: string; basis: NewCostBasis; amountInr: number; evidence: string }) {
  const { error } = await client().rpc('new_cost_input_save', {
    p_product_id: a.productId, p_cost_kind: a.costKind, p_size_label: a.sizeLabel, p_basis: a.basis, p_amount_inr: a.amountInr, p_evidence_reference: a.evidence,
  });
  if (error) throw new Error(error.message);
}

export async function reviewCostInput(id: string, approve: boolean, note: string) {
  const { error } = await client().rpc('new_cost_input_review', { p_id: id, p_approve: approve, p_note: note });
  if (error) throw new Error(error.message);
}

export async function listIngredients(): Promise<{ materialKey: string; materialName: string; unit: string }[]> {
  const { data, error } = await client().from('new_ingredient_master').select('material_key,material_name,base_unit').order('material_name');
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({ materialKey: r.material_key, materialName: r.material_name, unit: r.base_unit }));
}

export async function recordOpeningStock(a: { materialKey: string; quantity: number; unitCost: number | null; expiry: string | null; location: string; evidence: string; supplierName: string }) {
  const { data, error } = await client().rpc('new_raw_opening_stock', {
    p_material_key: a.materialKey, p_quantity: a.quantity, p_unit_cost: a.unitCost, p_expiry_date: a.expiry, p_storage_location: a.location, p_evidence: a.evidence, p_supplier_name: a.supplierName,
  });
  if (error) throw new Error(error.message);
  return data as { lotCode: string; priced: boolean };
}
