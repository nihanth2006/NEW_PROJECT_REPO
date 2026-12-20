// Pure row mapping for manufacturer batches (no client import, so it can be unit-tested).

export type LotRef = { lot_code?: string | null; material_name?: string | null; unit?: string | null; supplier_name?: string | null };

export const toIngredient = (c: any, idx: number) => {
  const lot: LotRef = Array.isArray(c.new_raw_material_lots) ? c.new_raw_material_lots[0] ?? {} : c.new_raw_material_lots ?? {};
  return {
    id: `${c.batch_id}-${idx}`,
    name: lot.material_name ?? c.material_key,
    quantity: Number(c.quantity ?? 0),
    unit: lot.unit ?? '',
    supplier: lot.supplier_name ?? undefined,
    lotCode: lot.lot_code ?? undefined,
    unitCost: c.unit_cost == null ? undefined : Number(c.unit_cost),
    lineTotal: c.unit_cost == null ? undefined : Math.round(Number(c.quantity ?? 0) * Number(c.unit_cost) * 100) / 100,
  };
};

export const toBatch = (r: any, consumption: any[]) => ({
  id: r.id,
  batch_id: r.id,
  batch_code: r.batch_code,
  persistedToSupabase: true,
  pickle_name: r.product_name,
  product_id: r.product_id,
  recipe_id: r.recipe_id,
  recipe_snapshot_id: r.recipe_snapshot_id,
  status: r.status,
  production_date: r.production_date,
  eligible_date: r.eligible_date,
  target_kg: r.planned_output_kg,
  produced_kg: r.produced_kg,
  wastage_kg: r.wastage_kg,
  manufacturing_location: r.storage_location || undefined,
  approval_notes: r.notes || undefined,
  created_at: r.created_at,
  verified_date: r.created_at,
  ingredient_snapshot: consumption.map(toIngredient),
});

