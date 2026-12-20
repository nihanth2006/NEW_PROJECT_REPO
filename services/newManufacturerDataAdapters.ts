// Shared adapters: map live new_* rows onto the shapes the analytics engines read.
// Fields the new_* schema does not carry stay undefined, so the engines treat them as absent.

// Adapters: map the live new_* rows onto the shapes the analytics engine reads.
// Fields the new_* schema does not carry are left undefined, so the engine treats them as absent.
export const adaptPurchaseOrder = (r: any) => ({
  ...r,
  source_requirement_id: r.requirement_id ?? null,
  quantity_ordered: r.quantity,
  accepted_quantity_ordered: r.quantity,
  quantity_received: r.received_quantity,
  quantity_accepted: r.accepted_quantity,
  quantity_rejected: r.rejected_quantity,
  fpo_name: r.supplier_name,
  ingredient_name: r.material_name,
  dispatched_at: r.dispatched_at,
});

export const adaptRawLot = (r: any) => ({
  ...r,
  lot_id: r.lot_code,
  material_name: r.material_name,
  supplier_name: r.supplier_name,
  unit: r.unit,
  available_qty: Number(r.on_hand_quantity ?? 0) - Number(r.reserved_quantity ?? 0),
  reserved_qty: Number(r.reserved_quantity ?? 0),
  quality_status: r.status === 'QUARANTINE' ? 'Quarantine' : undefined,
});

export const adaptProductionBatch = (r: any) => ({
  ...r,
  actual_kg: r.produced_kg,
  target_kg: r.planned_output_kg,
  started_at: r.created_at,
  // new_production_batches has no allocation table; the engine sees no allocations.
  allocations: [],
});

export const adaptPreservation = (r: any) => ({
  ...r,
  id: r.batch_id,
  created_at: r.created_at ?? r.preservation_start_date,
});

const FINISHED_STATUS_MAP: Record<string, string> = {
  ELIGIBLE: 'Released',
  EXPIRED: 'Expired',
  RECALLED: 'Recalled',
};

export const adaptFinishedLot = (r: any) => ({
  ...r,
  lot_code: r.batch_code,
  total_jars: r.jars_total,
  accepted_jars: r.jars_total,
  reserved_jars: 0,
  sold_jars: Math.max(0, Number(r.jars_total ?? 0) - Number(r.jars_remaining ?? 0)),
  status: FINISHED_STATUS_MAP[String(r.status)] ?? String(r.status),
  published_to_shop: false,
  released_at: r.manufactured_on,
});

