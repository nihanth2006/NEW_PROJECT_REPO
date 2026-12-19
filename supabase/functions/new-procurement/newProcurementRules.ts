// PicklePro · new-procurement pure rules (no I/O, no Deno APIs) so they can be unit-tested under Node.
// Used by index.ts. Keep this file free of imports.

export const PROCUREMENT_ACTIONS = [
  'receiving_queue',
  'po_from_requirement',
  'list_inventory',
  'create_production_batch',
  'supplier_requests',
  'registered_fpos',
  'supplier_inbox',
  'respond_request',
  'dispatch_request',
  'mark_viewed',
  'listing_respond',
] as const;

export type ProcurementAction = (typeof PROCUREMENT_ACTIONS)[number];

export const MANUFACTURER_ACTIONS: ReadonlySet<ProcurementAction> = new Set<ProcurementAction>([
  'receiving_queue',
  'po_from_requirement',
  'list_inventory',
  'create_production_batch',
  'registered_fpos',
]);

export const SUPPLIER_ACTIONS: ReadonlySet<ProcurementAction> = new Set<ProcurementAction>([
  'supplier_requests',
  'supplier_inbox',
  'respond_request',
]);

/** Actions with no backend equivalent. They return HTTP 501 NOT_IMPLEMENTED, never a fake success. */
export const NOT_IMPLEMENTED_ACTIONS: ReadonlySet<ProcurementAction> = new Set<ProcurementAction>([
  'dispatch_request',
  'mark_viewed',
  'listing_respond',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TARGET_KG = 100000;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function parseAction(value: unknown): ProcurementAction | null {
  return typeof value === 'string' && (PROCUREMENT_ACTIONS as readonly string[]).includes(value)
    ? (value as ProcurementAction)
    : null;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

export interface ProductionInput {
  productId: string;
  targetKg: number;
  notes: string;
  storageLocation: string;
  productionDate: string | null;
  recipeId: string | null;
}

export function validateRequirementId(body: Record<string, unknown>): Validation<string> {
  if (!isUuid(body.requirementId)) return { ok: false, error: 'requirementId must be a valid UUID.' };
  return { ok: true, value: body.requirementId };
}

export function validateProductionInput(body: Record<string, unknown>): Validation<ProductionInput> {
  const productId = typeof body.productId === 'string' ? body.productId.trim() : '';
  if (!PRODUCT_ID_RE.test(productId)) return { ok: false, error: 'productId is required and must be a valid product code.' };

  const targetKg = typeof body.targetKg === 'number' ? body.targetKg : Number(body.targetKg);
  if (!Number.isFinite(targetKg) || targetKg <= 0) return { ok: false, error: 'targetKg must be a positive number.' };
  if (targetKg > MAX_TARGET_KG) return { ok: false, error: `targetKg cannot exceed ${MAX_TARGET_KG}.` };

  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  if (notes.length > 500) return { ok: false, error: 'notes cannot exceed 500 characters.' };

  const storageLocation = typeof body.storageLocation === 'string' ? body.storageLocation.trim() : '';
  if (storageLocation.length > 120) return { ok: false, error: 'storageLocation cannot exceed 120 characters.' };

  let productionDate: string | null = null;
  if (body.productionDate !== undefined && body.productionDate !== null && body.productionDate !== '') {
    if (typeof body.productionDate !== 'string' || !DATE_RE.test(body.productionDate)) {
      return { ok: false, error: 'productionDate must be YYYY-MM-DD.' };
    }
    productionDate = body.productionDate;
  }

  let recipeId: string | null = null;
  if (body.recipeId !== undefined && body.recipeId !== null && body.recipeId !== '') {
    if (!isUuid(body.recipeId)) return { ok: false, error: 'recipeId must be a valid UUID when supplied.' };
    recipeId = body.recipeId;
  }

  return { ok: true, value: { productId, targetKg, notes, storageLocation, productionDate, recipeId } };
}

export interface RequirementRow {
  id: string;
  supplier_user_id: string;
  supplier_business_name: string | null;
  manufacturer_business_name?: string | null;
  ingredient_name: string;
  required_quantity_kg: number | string;
  required_quality_grade: string;
  desired_delivery_date: string | null;
  manufacturer_delivery_location: string;
  status: string;
  supplier_response_note: string;
  created_at: string;
}

/** Only confirmed or fulfilled requirements can reach the receiving queue. */
export const RECEIVABLE_REQUIREMENT_STATUSES: ReadonlySet<string> = new Set(['confirmed', 'fulfilled']);

/**
 * Maps a requirement to the shape the existing frontend expects (services/newPurchaseOrderWorkflow.ts).
 * canConfirmPo is false: the database creates a PO only from an accepted quotation (trigger new_quotation_after),
 * so a requirement without a PO cannot be turned into one by this function.
 */
export function mapRequirementRow(row: RequirementRow, hasPurchaseOrder: boolean) {
  const confirmable = RECEIVABLE_REQUIREMENT_STATUSES.has(row.status) && !hasPurchaseOrder;
  return {
    id: row.id,
    sourceRequirementId: row.id,
    supplierUserId: row.supplier_user_id,
    fpoName: row.supplier_business_name ?? '',
    manufacturerBusinessName: row.manufacturer_business_name ?? '',
    ingredientName: row.ingredient_name,
    quantityOrdered: Number(row.required_quantity_kg) || 0,
    qualityGrade: row.required_quality_grade,
    expectedDeliveryDate: row.desired_delivery_date ?? '',
    deliveryAddress: row.manufacturer_delivery_location,
    status: row.status,
    dispatchNotes: row.supplier_response_note ?? '',
    createdAt: row.created_at,
    hasPurchaseOrder,
    canConfirmPo: false,
    confirmBlockedReason: confirmable
      ? 'A purchase order can only be created from an accepted supplier quotation.'
      : '',
  };
}

export interface LotRow {
  id: string;
  lot_code: string;
  material_name: string;
  supplier_name: string;
  on_hand_quantity: number | string;
  reserved_quantity: number | string;
  unit: string;
  quality_grade: string;
  expiry_date: string | null;
  storage_location: string;
  received_at: string;
  status: string;
}

/** Maps a raw-material lot to the shape services/newPhase1ProductionService.ts expects. */
export function mapLotRow(row: LotRow) {
  const onHand = Number(row.on_hand_quantity) || 0;
  const reserved = Number(row.reserved_quantity) || 0;
  return {
    id: row.id,
    lot_id: row.lot_code,
    material_name: row.material_name,
    supplier_name: row.supplier_name,
    available_qty: Math.max(0, onHand - reserved),
    reserved_qty: reserved,
    unit: row.unit,
    received_date: String(row.received_at ?? '').slice(0, 10),
    expiry_date: row.expiry_date ?? null,
    quality_status: row.status,
    quality_grade: row.quality_grade,
    storage_location: row.storage_location,
  };
}

/**
 * new_start_production returns { batchId, batchCode, status, eligibleDate }.
 * The frontend (services/newPhase1ProductionService.ts) reads batch.id, so map it explicitly.
 */
export function mapBatchResult(raw: unknown) {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: typeof r.batchId === 'string' ? r.batchId : null,
    batchCode: typeof r.batchCode === 'string' ? r.batchCode : null,
    status: typeof r.status === 'string' ? r.status : null,
    eligibleDate: typeof r.eligibleDate === 'string' ? r.eligibleDate : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Adapters for the B2B procurement contracts used by data/repositories/b2bSupabaseRepository.ts.
// The frontend mappers (mapNotification, mapFpoRequestRecipient, mapFpoQuote, mapRpcFpoRow) read the field names
// returned here, so the adaptation lives on the server and the frontend needs no change.
// ---------------------------------------------------------------------------------------------------------------

export const FPO_REQUIREMENT_STATUS_LABEL: Record<string, string> = {
  pending: 'NEW',
  in_discussion: 'IN_DISCUSSION',
  confirmed: 'ACCEPTED',
  rejected: 'DECLINED',
  cancelled: 'CANCELLED',
  fulfilled: 'FULFILLED',
};

export const QUOTATION_STATUS_LABEL: Record<string, string> = {
  Draft: 'DRAFT',
  Sent: 'REQUESTED',
  Viewed: 'VIEWED',
  Quoted: 'QUOTED',
  Negotiating: 'NEGOTIATING',
  Accepted: 'ACCEPTED',
  Rejected: 'DECLINED',
  Expired: 'EXPIRED',
};

export interface NotificationRow {
  id: string;
  role: string | null;
  icon: string | null;
  title: string | null;
  body: string | null;
  created_at: string;
  target_route: string | null;
  unread: boolean | null;
}

/** public.notifications row -> AppNotification (mapNotification). */
export function mapNotificationRow(row: NotificationRow) {
  return {
    id: row.id,
    role: row.role ?? '',
    icon: row.icon ?? 'notifications-outline',
    title: row.title ?? '',
    body: row.body ?? '',
    time_label: String(row.created_at ?? '').slice(0, 16).replace('T', ' '),
    target_route: row.target_route ?? '/shared/notifications',
    unread: Boolean(row.unread),
  };
}

/** new_manufacturer_requirements row -> FpoRequestRecipient (mapFpoRequestRecipient). The requirement id is the recipient id. */
export function mapRequirementToRecipient(row: Record<string, any>) {
  return {
    id: String(row.id),
    request_id: String(row.id),
    manufacturer_id: String(row.manufacturer_user_id),
    manufacturer_name: row.manufacturer_business_name ?? 'Manufacturer',
    fpo_id: String(row.supplier_user_id),
    fpo_name: row.supplier_business_name ?? 'Registered FPO',
    raw_material: row.ingredient_name,
    quality_grade: row.required_quality_grade,
    required_quantity: Number(row.required_quantity_kg) || 0,
    unit: 'kg',
    max_price_per_unit: 0,
    required_delivery_date: row.desired_delivery_date ?? '',
    delivery_address: row.manufacturer_delivery_location ?? '',
    delivery_city_state: [row.supplier_city, row.supplier_state].filter(Boolean).join(', '),
    notes: row.additional_requirements ?? '',
    match_score: 0,
    eligibility_status: 'eligible',
    eligibility_summary: '',
    status: FPO_REQUIREMENT_STATUS_LABEL[row.status] ?? String(row.status ?? '').toUpperCase(),
    supplier_note: row.supplier_response_note ?? '',
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at,
  };
}

/** new_business_chat_quotations row -> FpoMarketplaceQuote (mapFpoQuote). */
export function mapQuotationToQuote(row: Record<string, any>, names: { manufacturerName?: string; supplierName?: string } = {}) {
  return {
    id: String(row.id),
    request_id: row.open_request_id ?? null,
    recipient_id: row.requirement_id ?? null,
    listing_id: null,
    manufacturer_id: String(row.manufacturer_user_id),
    manufacturer_name: names.manufacturerName ?? 'Manufacturer',
    fpo_id: String(row.supplier_user_id),
    fpo_name: names.supplierName ?? 'Registered FPO',
    initiated_by: 'manufacturer',
    raw_material: row.material_name,
    quality_grade: row.quoted_grade ?? row.required_grade ?? '',
    quantity: Number(row.required_quantity) || 0,
    unit: row.unit,
    target_price_per_unit: row.expected_price ?? null,
    quoted_price_per_unit: row.quoted_price_per_unit ?? null,
    delivery_charge: 0,
    delivery_by: row.delivery_commitment ?? '',
    packaging: '',
    payment_terms: '',
    notes: row.additional_terms ?? row.additional_requirements ?? '',
    status: QUOTATION_STATUS_LABEL[row.status] ?? String(row.status ?? 'REQUESTED').toUpperCase(),
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at,
  };
}

/** A requirement after a supplier accepts or declines it, shaped as an FpoMarketplaceQuote for respond_request. */
export function mapRequirementToQuote(row: Record<string, any>) {
  return {
    id: String(row.id),
    request_id: String(row.id),
    recipient_id: String(row.id),
    listing_id: null,
    manufacturer_id: String(row.manufacturer_user_id),
    manufacturer_name: row.manufacturer_business_name ?? 'Manufacturer',
    fpo_id: String(row.supplier_user_id),
    fpo_name: row.supplier_business_name ?? 'Registered FPO',
    initiated_by: 'manufacturer',
    raw_material: row.ingredient_name,
    quality_grade: row.required_quality_grade,
    quantity: Number(row.required_quantity_kg) || 0,
    unit: 'kg',
    delivery_charge: 0,
    delivery_by: '',
    packaging: '',
    payment_terms: '',
    notes: row.supplier_response_note ?? '',
    status: FPO_REQUIREMENT_STATUS_LABEL[row.status] ?? String(row.status ?? '').toUpperCase(),
    created_at: row.created_at,
    updated_at: row.updated_at ?? row.created_at,
  };
}

/** new_supplier_directory row -> RegisteredFpoRecord summary (mapRpcFpoRow). Inventory and listings are not included. */
export function mapSupplierDirectoryRow(row: Record<string, any>) {
  return {
    id: String(row.supplier_user_id),
    org_name: row.supplier_name ?? 'Verified Supplier',
    supplier_type: row.supplier_type || 'Farmer Producer Organization',
    city: row.city ?? '',
    state: row.state ?? '',
    verification_status: 'Verified',
    active_listings: Number(row.active_listings) || 0,
    ingredient_names: Array.isArray(row.ingredient_names) ? row.ingredient_names : [],
    inventory: [],
    listings: [],
    quotations: [],
    quality_records: [],
    shipments: [],
    summary_only: true,
  };
}
