// PicklePro manufacturer module — typed client for the Supabase RPC backend (migrations new_mfg_01..04).
// Every call runs as the signed-in user (RLS + SECURITY DEFINER RPC checks apply). No mock data, no local state.
import { supabase } from '@/lib/supabase';

export class NewMfgBackendError extends Error {
  constructor(message: string, public code?: string) {
    super(message);
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!supabase) throw new NewMfgBackendError('Backend is not configured.', 'NOT_CONFIGURED');
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new NewMfgBackendError(error.message, error.code);
  return data as T;
}

export interface RecipeIngredientInput { materialName: string; quantityPerKg: number; unit?: string }

export const newMfgBackend = {
  dashboard: () => rpc<Record<string, any>>('new_manufacturer_dashboard'),

  // Recipes: manufacturer enters, admin approves. Versioning is internal (immutable snapshots) and never shown.
  recipeSave: (productId: string, shelfLifeDays: number | null, maturationDays: number | null, processNotes: string, ingredients: RecipeIngredientInput[]) =>
    rpc<string>('new_recipe_save', { p_product_id: productId, p_shelf_life_days: shelfLifeDays, p_maturation_days: maturationDays, p_process_notes: processNotes, p_ingredients: ingredients }),
  recipeSetEvidence: (recipeId: string, evidence: string) => rpc<void>('new_recipe_set_evidence', { p_recipe_id: recipeId, p_evidence: evidence }),
  recipeSubmit: (recipeId: string) => rpc<void>('new_recipe_submit', { p_recipe_id: recipeId }),
  /** Admin only; the RPC refuses a manufacturer approving their own recipe. */
  recipeReview: (recipeId: string, approve: boolean, reason?: string) => rpc<string>('new_recipe_review', { p_recipe_id: recipeId, p_approve: approve, p_reason: reason ?? null }),

  // Production + QC
  productionCheck: (productId: string, plannedKg: number) => rpc<any>('new_production_check', { p_product_id: productId, p_planned_kg: plannedKg }),
  startProduction: (productId: string, plannedKg: number, storageLocation = '', notes = '', productionDate?: string) =>
    rpc<any>('new_start_production', { p_product_id: productId, p_planned_kg: plannedKg, p_storage_location: storageLocation, p_notes: notes, ...(productionDate ? { p_production_date: productionDate } : {}) }),
  completeProduction: (batchId: string, producedKg: number, wastageKg = 0) =>
    rpc<any>('new_complete_production', { p_batch_id: batchId, p_produced_kg: producedKg, p_wastage_kg: wastageKg }),
  batchReadyForQc: (batchId: string) => rpc<any>('new_batch_ready_for_qc', { p_batch_id: batchId }),
  qcInspect: (batchId: string, result: 'APPROVED' | 'REJECTED' | 'NEEDS_REVIEW', scores: { taste: number; aroma: number; texture: number; color: number; ph: number }, notes = '', jarCounts?: Record<string, number>) =>
    rpc<any>('new_qc_inspect', { p_batch_id: batchId, p_result: result, p_taste: scores.taste, p_aroma: scores.aroma, p_texture: scores.texture, p_color: scores.color, p_ph: scores.ph, p_notes: notes, p_jar_counts: jarCounts ?? null }),

  // Raw stock (adjust / waste / return need a reason; stock can never go negative)
  rawStockAction: (lotId: string, action: 'ADJUST' | 'WASTE' | 'RETURN', quantity: number, reason: string) =>
    rpc<any>('new_raw_stock_action', { p_lot_id: lotId, p_action: action, p_quantity: quantity, p_reason: reason }),
  rawSetThreshold: (materialName: string, minQuantity: number) => rpc<void>('new_raw_set_threshold', { p_material_name: materialName, p_min_quantity: minQuantity }),

  // Notebook digitisation (verified rows only feed forecasting)
  notebookSessionCreate: (sourceType: 'IMAGE_UPLOAD' | 'CAMERA' | 'PDF', fileName: string, totalPages: number, storagePath?: string) =>
    rpc<string>('new_notebook_session_create', { p_source_type: sourceType, p_file_name: fileName, p_total_pages: totalPages, p_storage_path: storagePath ?? null }),
  salesImport: (sessionId: string | null, entries: Record<string, unknown>[], source: 'NOTEBOOK' | 'MANUAL' = 'NOTEBOOK') =>
    rpc<{ inserted: number; duplicates: number; needsReview: number; rejected: number }>('new_sales_import', { p_session_id: sessionId, p_entries: entries, p_source: source }),
  salesVerify: (ids: string[], confirmFlagged = false) => rpc<number>('new_sales_verify', { p_ids: ids, p_confirm_flagged: confirmFlagged }),
  salesReject: (ids: string[]) => rpc<number>('new_sales_reject', { p_ids: ids }),
  forecastReadiness: (minMonths = 3) => rpc<any[]>('new_forecast_readiness', { p_min_months: minMonths }),

  // Planning / costing / outlets / insights
  mrpPlan: (plan: { productId: string; plannedKg: number }[]) => rpc<any>('new_mrp_plan', { p_plan: plan }),
  costCalculate: (batchId: string, expenses: { label: string; amount: number }[], sellingPricePerKg: number | null, save = false) =>
    rpc<any>('new_cost_calculate', { p_batch_id: batchId, p_expenses: expenses, p_selling_price_per_kg: sellingPricePerKg, p_save: save }),
  outletSave: (id: string | null, name: string, contact: string, phone: string, address: string, city: string) =>
    rpc<string>('new_outlet_save', { p_id: id, p_name: name, p_contact: contact, p_phone: phone, p_address: address, p_city: city }),
  outletOrderCreate: (outletId: string, productId: string, size: string, jars: number, unitPrice: number, notes = '') =>
    rpc<any>('new_outlet_order_create', { p_outlet_id: outletId, p_product_id: productId, p_size_label: size, p_jars: jars, p_unit_price: unitPrice, p_notes: notes }),
  outletOrderStatus: (orderId: string, status: 'DISPATCHED' | 'DELIVERED' | 'CANCELLED') => rpc<any>('new_outlet_order_status', { p_order_id: orderId, p_status: status }),
  report: (from: string, to: string) => rpc<any>('new_manufacturer_report', { p_from: from, p_to: to }),
  tasteIntelligence: (days = 180, minSamples = 3) => rpc<any>('new_taste_intelligence', { p_days: days, p_min_samples: minSamples }),

  // Chat: one system (new_chat_*). Unread counts for the Chat tab badge.
  chatUnreadTotal: () => rpc<number>('new_chat_unread_total'),
};
