import { supabase } from '@/lib/supabase';
import { pickLocalFileResult, uploadFpoMarketplaceMedia } from '@/lib/supabaseStorage';
import { fpoMediaTarget } from '@/lib/newFpoMediaTargets';
import type { PickedChatFile } from './newChatFilePicker';
import type { ShipmentStage } from './newSupplierOpsRules';
import { GODOWN_PHOTO_LIMIT, isOwnGodownPhotoPath } from './newSupplierOpsRules';

// Supabase-only data layer for the supplier operations screens. Every read is RLS-scoped; every write is an RPC.
// No mock data and no local fallback: when Supabase has no rows the screens show real empty states.

export interface SupplierPo {
  id: string;
  poNumber: string;
  manufacturerUserId: string;
  manufacturerName: string;
  materialName: string;
  qualityGrade: string;
  quantity: number;
  unit: string;
  pricePerUnit: number;
  totalAmount: number;
  paymentTerms: string;
  paymentStatus: string;
  creditDays: number | null;
  status: string;
  expectedDeliveryDate: string | null;
  deliveryLocation: string;
  dispatchReference: string | null;
  receivedQuantity: number;
  acceptedQuantity: number;
  rejectedQuantity: number;
  supplierConfirmedAt: string | null;
  cancelledReason: string | null;
  conversationId: string | null;
  quotationId: string | null;
  createdAt: string;
}

export interface SupplierShipment {
  id: string;
  shipmentRef: string;
  purchaseOrderId: string;
  manufacturerUserId: string;
  godownId: string | null;
  ingredientId: string | null;
  materialName: string;
  quantity: number;
  unit: string;
  stage: ShipmentStage;
  preparedQuantity: number | null;
  packagingDetails: string;
  transporterName: string;
  vehicleNumber: string;
  trackingReference: string;
  dispatchDate: string | null;
  expectedArrival: string | null;
  deliveryRemarks: string;
  proofOfDispatchPath: string | null;
  proofOfDeliveryPath: string | null;
  dispatchedAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

export interface ShipmentHistoryRow { id: number; fromStage: string | null; toStage: string; note: string; createdAt: string }

export interface Receivable {
  invoice_id: string; invoice_number: string; purchase_order_id: string; manufacturer_user_id: string; material_name: string;
  quantity: number; unit: string; subtotal: number; tax_rate: number; tax_amount: number; total_amount: number;
  invoice_date: string; due_date: string; status: string; verified_paid: number; recorded_receipts: number;
  amount_received: number; outstanding_amount: number; payment_state: string;
  /** ORIGINAL (first invoice of the PO) or SUPPLEMENTARY (additional accepted quantity); added by migration 07. */
  invoice_kind?: 'ORIGINAL' | 'SUPPLEMENTARY'; parent_invoice_id?: string | null;
}

export interface GodownInventoryRow {
  godown_id: string; godown_name: string; storage_capacity_kg: number | null; stored_kg: number; available_kg: number;
  reserved_kg: number; listing_count: number; free_capacity_kg: number | null;
}

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOT_FOUND_MSG = 'This record could not be found. Please open it from its list.';
const isId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);
export { GODOWN_PHOTO_LIMIT, isOwnGodownPhotoPath };

const n = (v: unknown) => Number(v ?? 0);

function mapPo(r: any): SupplierPo {
  return {
    id: r.id, poNumber: r.po_number, manufacturerUserId: r.manufacturer_user_id, manufacturerName: r.manufacturer_name ?? '',
    materialName: r.material_name, qualityGrade: r.quality_grade ?? '', quantity: n(r.quantity), unit: r.unit ?? 'kg',
    pricePerUnit: n(r.price_per_unit), totalAmount: n(r.total_amount), paymentTerms: r.payment_terms ?? '',
    paymentStatus: r.payment_status ?? '', creditDays: r.credit_days ?? null, status: r.status, expectedDeliveryDate: r.expected_delivery_date ?? null,
    deliveryLocation: r.delivery_location ?? '', dispatchReference: r.dispatch_reference ?? null,
    receivedQuantity: n(r.received_quantity), acceptedQuantity: n(r.accepted_quantity), rejectedQuantity: n(r.rejected_quantity),
    supplierConfirmedAt: r.supplier_confirmed_at ?? null, cancelledReason: r.cancelled_reason ?? null, conversationId: r.conversation_id ?? null,
    quotationId: r.quotation_id ?? null, createdAt: r.created_at,
  };
}

function mapShipment(r: any): SupplierShipment {
  return {
    id: r.id, shipmentRef: r.shipment_ref, purchaseOrderId: r.purchase_order_id, manufacturerUserId: r.manufacturer_user_id,
    godownId: r.godown_id ?? null, ingredientId: r.ingredient_id ?? null, materialName: r.material_name, quantity: n(r.quantity),
    unit: r.unit ?? 'kg', stage: r.stage, preparedQuantity: r.prepared_quantity == null ? null : n(r.prepared_quantity),
    packagingDetails: r.packaging_details ?? '', transporterName: r.transporter_name ?? '', vehicleNumber: r.vehicle_number ?? '',
    trackingReference: r.tracking_reference ?? '', dispatchDate: r.dispatch_date ?? null, expectedArrival: r.expected_arrival ?? null,
    deliveryRemarks: r.delivery_remarks ?? '', proofOfDispatchPath: r.proof_of_dispatch_path ?? null,
    proofOfDeliveryPath: r.proof_of_delivery_path ?? null, dispatchedAt: r.dispatched_at ?? null,
    deliveredAt: r.delivered_at ?? null, createdAt: r.created_at,
  };
}

async function currentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user?.id ?? null;
}

export const newSupplierOpsService = {
  currentUserId,

  // ------------------------------------------------------------ orders
  async listPurchaseOrders(): Promise<Result<SupplierPo[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('new_purchase_orders').select('*')
      .eq('supplier_user_id', uid).order('created_at', { ascending: false }).limit(300);
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map(mapPo) };
  },

  async getPurchaseOrder(id: string): Promise<Result<{ po: SupplierPo; history: { toStatus: string; note: string; createdAt: string }[] }>> {
    if (!isId(id)) return fail(NOT_FOUND_MSG);
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_purchase_orders').select('*').eq('id', id).maybeSingle();
    if (error) return fail(error.message);
    if (!data) return fail('Order not found.');
    const { data: hist } = await supabase.from('new_purchase_order_history').select('to_status, note, created_at')
      .eq('purchase_order_id', id).order('created_at', { ascending: true });
    return { ok: true, data: { po: mapPo(data), history: (hist ?? []).map((h: any) => ({ toStatus: h.to_status, note: h.note ?? '', createdAt: h.created_at })) } };
  },

  async confirmPurchaseOrder(id: string): Promise<Result<SupplierPo>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_supplier_confirm_po', { p_purchase_order_id: id });
    if (error) return fail(error.message);
    return { ok: true, data: mapPo(data) };
  },

  /** Credit terms reuse the existing PO RPC (supplier grants credit while awaiting payment). This is not payment processing. */
  async grantCredit(id: string, days: number, note = ''): Promise<Result<SupplierPo>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_po_grant_credit', { p_purchase_order_id: id, p_credit_days: days, p_note: note });
    if (error) return fail(error.message);
    return { ok: true, data: mapPo(data) };
  },

  /** Decline (cancel) a purchase order with a reason. The database allows this only before payment, or on credit
   *  terms before anything is received, and records the reason in the order history. */
  async declinePurchaseOrder(id: string, reason: string): Promise<Result<SupplierPo>> {
    if (!supabase) return fail('Backend is not configured.');
    const why = reason.trim();
    if (why.length < 3) return fail('Enter a reason for declining (at least 3 characters).');
    const { data, error } = await supabase.rpc('new_po_update_status', { p_purchase_order_id: id, p_status: 'CANCELLED', p_note: why.slice(0, 300), p_dispatch_reference: null });
    if (error) return fail(error.message);
    return { ok: true, data: mapPo(data) };
  },

  // ------------------------------------------------------------ shipments
  async listShipments(poId?: string): Promise<Result<SupplierShipment[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    let q = supabase.from('new_shipments').select('*').eq('supplier_user_id', uid).order('created_at', { ascending: false }).limit(300);
    if (poId) q = q.eq('purchase_order_id', poId);
    const { data, error } = await q;
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map(mapShipment) };
  },

  async getShipment(id: string): Promise<Result<{ shipment: SupplierShipment; history: ShipmentHistoryRow[] }>> {
    if (!isId(id)) return fail(NOT_FOUND_MSG);
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_shipments').select('*').eq('id', id).maybeSingle();
    if (error) return fail(error.message);
    if (!data) return fail('Shipment not found.');
    const { data: hist } = await supabase.from('new_shipment_stage_history').select('*').eq('shipment_id', id).order('created_at', { ascending: true });
    return {
      ok: true,
      data: {
        shipment: mapShipment(data),
        history: (hist ?? []).map((h: any) => ({ id: h.id, fromStage: h.from_stage, toStage: h.to_stage, note: h.note ?? '', createdAt: h.created_at })),
      },
    };
  },

  async createShipment(poId: string, quantity: number, godownId?: string | null, ingredientId?: string | null): Promise<Result<SupplierShipment>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_ship_create', {
      p_purchase_order_id: poId, p_quantity: quantity, p_godown_id: godownId ?? null, p_ingredient_id: ingredientId ?? null,
    });
    if (error) return fail(error.message);
    return { ok: true, data: mapShipment(data) };
  },

  async advanceShipment(id: string, toStage: ShipmentStage, details: Record<string, unknown> = {}): Promise<Result<SupplierShipment>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_ship_advance', { p_shipment_id: id, p_to_stage: toStage, p_details: details });
    if (error) return fail(error.message);
    return { ok: true, data: mapShipment(data) };
  },

  /** Upload a proof/photo to the private shipment bucket (path = <supplier uid>/<shipment id>/<file>). Returns the storage path. */
  async uploadShipmentProof(shipmentId: string, file: PickedChatFile): Promise<Result<string>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const safe = file.fileName.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80);
    const path = `${uid}/${shipmentId}/${Date.now()}-${safe}`;
    const { error } = await supabase.storage.from('new-shipment-proofs').upload(path, file.bytes, { contentType: file.mimeType, upsert: false });
    if (error) return fail(error.message);
    return { ok: true, data: path };
  },

  async signedProofUrl(path: string): Promise<string | null> {
    if (!supabase || !path) return null;
    const { data } = await supabase.storage.from('new-shipment-proofs').createSignedUrl(path, 300);
    return data?.signedUrl ?? null;
  },

  // ------------------------------------------------------------ invoices / receivables
  async listReceivables(): Promise<Result<Receivable[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('new_supplier_receivables').select('*').eq('supplier_user_id', uid).order('invoice_date', { ascending: false }).limit(300);
    if (error) return fail(error.message);
    return {
      ok: true,
      data: (data ?? []).map((r: any) => ({
        ...r, quantity: n(r.quantity), subtotal: n(r.subtotal), tax_rate: n(r.tax_rate), tax_amount: n(r.tax_amount),
        total_amount: n(r.total_amount), verified_paid: n(r.verified_paid), recorded_receipts: n(r.recorded_receipts),
        amount_received: n(r.amount_received), outstanding_amount: n(r.outstanding_amount),
      })),
    };
  },

  async listReceipts(invoiceId: string): Promise<Result<{ id: string; amount: number; mode: string; reference: string; receivedOn: string; note: string }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_supplier_invoice_receipts').select('*').eq('invoice_id', invoiceId).order('received_on', { ascending: false });
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, amount: n(r.amount_inr), mode: r.mode, reference: r.reference ?? '', receivedOn: r.received_on, note: r.note ?? '' })) };
  },

  async listVerifiedPayments(poId: string): Promise<Result<{ amount: number; reference: string | null; paidAt: string | null }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_supplier_payment_history')
      .select('amount_inr, razorpay_payment_id, paid_at, payment_status, failure_reason').eq('purchase_order_id', poId).eq('payment_status', 'PAID');
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).filter((r: any) => !r.failure_reason).map((r: any) => ({ amount: n(r.amount_inr), reference: r.razorpay_payment_id ?? null, paidAt: r.paid_at ?? null })) };
  },

  async generateInvoice(poId: string, taxRatePct: number, dueDate?: string | null, notes = ''): Promise<Result<{ id: string; invoiceNumber: string }>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_supplier_generate_invoice', {
      p_purchase_order_id: poId, p_tax_rate: taxRatePct, p_due_date: dueDate || null, p_notes: notes,
    });
    if (error) return fail(error.message);
    return { ok: true, data: { id: data.id, invoiceNumber: data.invoice_number } };
  },

  async recordReceipt(invoiceId: string, amount: number, mode: string, reference = '', receivedOn?: string | null, note = ''): Promise<Result<string>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_supplier_record_receipt', {
      p_invoice_id: invoiceId, p_amount: amount, p_mode: mode, p_reference: reference, p_received_on: receivedOn || null, p_note: note,
    });
    if (error) return fail(error.message);
    return { ok: true, data: String(data) };
  },

  // ------------------------------------------------------------ godowns / stock
  async listGodownInventory(): Promise<Result<GodownInventoryRow[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('new_godown_inventory').select('*').eq('supplier_user_id', uid).order('godown_name');
    if (error) return fail(error.message);
    return {
      ok: true,
      data: (data ?? []).map((r: any) => ({
        ...r, storage_capacity_kg: r.storage_capacity_kg == null ? null : n(r.storage_capacity_kg), stored_kg: n(r.stored_kg),
        available_kg: n(r.available_kg), reserved_kg: n(r.reserved_kg), listing_count: n(r.listing_count),
        free_capacity_kg: r.free_capacity_kg == null ? null : n(r.free_capacity_kg),
      })),
    };
  },

  async listGodownListings(godownId: string): Promise<Result<{ id: string; name: string; category: string; availableKg: number; reservedKg: number; totalKg: number; pricePerKg: number | null; isActive: boolean }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_supplier_ingredients').select('id, ingredient_name, ingredient_category, available_quantity_kg, reserved_quantity_kg, total_quantity_kg, price_per_kg, is_active').eq('godown_id', godownId).order('ingredient_name');
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, name: r.ingredient_name, category: r.ingredient_category, availableKg: n(r.available_quantity_kg), reservedKg: n(r.reserved_quantity_kg), totalKg: n(r.total_quantity_kg), pricePerKg: r.price_per_kg == null ? null : n(r.price_per_kg), isActive: r.is_active })) };
  },

  async listGodownLedger(godownId: string): Promise<Result<{ id: string; createdAt: string; ingredientName: string; changeType: string; deltaKg: number; newAvailableKg: number; note: string }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_godown_stock_ledger').select('*').eq('godown_id', godownId).order('created_at', { ascending: false }).limit(200);
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, createdAt: r.created_at, ingredientName: r.ingredient_name, changeType: r.change_type, deltaKg: n(r.delta_kg), newAvailableKg: n(r.new_available_kg), note: r.note ?? '' })) };
  },

  async transferStock(ingredientId: string, toGodownId: string, quantityKg: number, note = ''): Promise<Result<string>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_transfer_stock', { p_ingredient_id: ingredientId, p_to_godown_id: toGodownId, p_quantity_kg: quantityKg, p_note: note });
    if (error) return fail(error.message);
    return { ok: true, data: String(data) };
  },

  async updateGodownProfile(id: string, g: { name: string; address: string; city: string; state: string; postalCode: string; contactPerson: string; contactNumber: string; capacityKg: number | null; godownType: string; registrationDetails: string; photoPaths?: string[] }): Promise<Result<true>> {
    if (!supabase) return fail('Backend is not configured.');
    let photos: string[] | null = null;
    if (g.photoPaths) {
      const uid = await currentUserId();
      if (!uid) return fail('Please sign in.');
      const bad = g.photoPaths.find((pth) => !isOwnGodownPhotoPath(uid, pth));
      if (bad) return fail('Godown photos must be uploaded from this account.');
      if (g.photoPaths.length > GODOWN_PHOTO_LIMIT) return fail(`Up to ${GODOWN_PHOTO_LIMIT} godown photos are allowed.`);
      photos = g.photoPaths;
    }
    const { error } = await supabase.rpc('new_update_godown_and_sync_ingredients', {
      p_godown_id: id, p_godown_name: g.name, p_address: g.address, p_city: g.city, p_state: g.state, p_postal_code: g.postalCode,
      p_contact_person: g.contactPerson, p_contact_number: g.contactNumber, p_storage_capacity_kg: g.capacityKg,
      p_godown_type: g.godownType, p_registration_details: g.registrationDetails, p_photo_paths: photos,
    });
    if (error) return fail(error.message);
    return { ok: true, data: true };
  },

  /** Public URL of a godown photo (stored with the approved-supplier photo upload in fpo-marketplace-media). */
  godownPhotoUrl(path: string): string | null {
    if (!supabase || !path) return null;
    return supabase.storage.from(fpoMediaTarget('product-photos').bucket).getPublicUrl(path).data.publicUrl ?? null;
  },

  async getGodown(id: string): Promise<Result<any>> {
    if (!isId(id)) return fail(NOT_FOUND_MSG);
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.from('new_supplier_godowns').select('*').eq('id', id).maybeSingle();
    if (error) return fail(error.message);
    if (!data) return fail('Godown not found.');
    return { ok: true, data };
  },

  async listMyListings(): Promise<Result<{ id: string; name: string; godownId: string | null; godownName: string; availableKg: number; reservedKg: number }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('new_supplier_ingredients').select('id, ingredient_name, godown_id, godown_name, available_quantity_kg, reserved_quantity_kg').eq('supplier_user_id', uid).eq('is_active', true).order('ingredient_name');
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, name: r.ingredient_name, godownId: r.godown_id ?? null, godownName: r.godown_name ?? '', availableKg: n(r.available_quantity_kg), reservedKg: n(r.reserved_quantity_kg) })) };
  },

  // ------------------------------------------------------------ categories
  async listCategories(includeInactive = false): Promise<Result<{ id: string; name: string; sortOrder: number; isActive: boolean }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    let q = supabase.from('new_ingredient_categories').select('*').order('sort_order').order('name');
    if (!includeInactive) q = q.eq('is_active', true);
    const { data, error } = await q;
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, name: r.name, sortOrder: n(r.sort_order), isActive: r.is_active })) };
  },
  async saveCategory(input: { id?: string; name: string; sortOrder: number; isActive: boolean }): Promise<Result<true>> {
    if (!supabase) return fail('Backend is not configured.');
    const row = { name: input.name.trim(), sort_order: input.sortOrder, is_active: input.isActive };
    const { error } = input.id ? await supabase.from('new_ingredient_categories').update(row).eq('id', input.id) : await supabase.from('new_ingredient_categories').insert(row);
    if (error) return fail(error.message);
    return { ok: true, data: true };
  },

  // ------------------------------------------------------------ audit, quotations, profile, documents
  async listAuditLogs(): Promise<Result<{ id: string; action: string; fromStatus: string | null; toStatus: string | null; note: string; actorRole: string; createdAt: string }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('supplier_audit_logs').select('*').eq('supplier_id', uid).order('created_at', { ascending: false }).limit(200);
    if (error) return fail(error.message);
    return { ok: true, data: (data ?? []).map((r: any) => ({ id: r.id, action: r.action, fromStatus: r.from_status, toStatus: r.to_status, note: r.note ?? '', actorRole: r.actor_role, createdAt: r.created_at })) };
  },

  async listQuotations(): Promise<Result<any[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('new_business_chat_quotations').select('*').eq('supplier_user_id', uid).order('created_at', { ascending: false }).limit(300);
    if (error) return fail(error.message);
    return { ok: true, data: data ?? [] };
  },

  async getProfile(): Promise<Result<{ profile: any; documents: any[]; godowns: any[] }>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const [p, d, g] = await Promise.all([
      supabase.from('supplier_profiles').select('*').eq('id', uid).maybeSingle(),
      supabase.from('supplier_documents').select('*').eq('supplier_id', uid).is('superseded_at', null).order('uploaded_at', { ascending: false }),
      supabase.from('new_supplier_godowns').select('id, godown_name, city, state, is_active').eq('supplier_user_id', uid).order('godown_name'),
    ]);
    if (p.error) return fail(p.error.message);
    if (!p.data) return fail('Supplier profile not found.');
    return { ok: true, data: { profile: p.data, documents: d.data ?? [], godowns: g.data ?? [] } };
  },

  /** Quality certificates the supplier uploaded (private supplier-documents/<uid>/quality-certificates). Each file is
   *  returned with a short-lived signed URL; the bucket is never public. */
  async listQualityCertificates(): Promise<Result<{ name: string; path: string; uploadedAt: string | null; url: string | null }[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const target = fpoMediaTarget('quality-certificates');
    const folder = `${uid}/quality-certificates`;
    const { data, error } = await supabase.storage.from(target.bucket).list(folder, { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
    if (error) return fail(error.message);
    const files = (data ?? []).filter((f: any) => f.id && f.name);
    const rows = await Promise.all(files.map(async (f: any) => {
      const path = `${folder}/${f.name}`;
      const { data: signed } = await supabase!.storage.from(target.bucket).createSignedUrl(path, target.signedUrlTtlSeconds ?? 600);
      return { name: String(f.name).replace(/^\d+-/, ''), path, uploadedAt: f.created_at ?? null, url: signed?.signedUrl ?? null };
    }));
    return { ok: true, data: rows };
  },

  /** Pick and upload one quality certificate (PDF/JPG/PNG, validated). Storage policy: approved suppliers, own folder only. */
  async uploadQualityCertificate(): Promise<Result<string> | { ok: false; cancelled: true; error: string }> {
    const pickedRes = await pickLocalFileResult('application/pdf,image/jpeg,image/png');
    if (pickedRes.error) return fail(pickedRes.error);
    const picked = pickedRes.file;
    if (!picked) return { ok: false, cancelled: true, error: 'No file selected.' };
    const up = await uploadFpoMarketplaceMedia({ folder: 'quality-certificates', file: picked.blob, fileName: picked.name, mimeType: picked.mimeType });
    if (up.error || !up.data) return fail(up.error || 'Upload failed.');
    return { ok: true, data: up.data.path };
  },

  async listDocumentHistory(): Promise<Result<any[]>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const { data, error } = await supabase.from('supplier_documents').select('*').eq('supplier_id', uid).order('uploaded_at', { ascending: false });
    if (error) return fail(error.message);
    return { ok: true, data: data ?? [] };
  },

  /** Counts for the Home overview. Every number is a count of real rows; nothing is estimated. */
  async homeOverview(): Promise<Result<{
    listings: number; availableKg: number; reservedKg: number; openRequests: number; inquiries: number; pendingQuotations: number;
    newOrders: number; confirmedOrders: number; pendingDeliveries: number; completedOrders: number; invoiced: number; outstanding: number;
  }>> {
    if (!supabase) return fail('Backend is not configured.');
    const uid = await currentUserId();
    if (!uid) return fail('Please sign in.');
    const [ing, req, inq, quo, pos, sh, rec] = await Promise.all([
      supabase.from('new_supplier_ingredients').select('available_quantity_kg, reserved_quantity_kg, is_active').eq('supplier_user_id', uid),
      supabase.from('new_open_requests').select('id', { count: 'exact', head: true }).in('status', ['open', 'offers_received']),
      supabase.from('new_manufacturer_requirements').select('id', { count: 'exact', head: true }).eq('supplier_user_id', uid).in('status', ['pending', 'in_discussion']),
      supabase.from('new_business_chat_quotations').select('id', { count: 'exact', head: true }).eq('supplier_user_id', uid).in('status', ['Sent', 'Viewed', 'Negotiating']),
      supabase.from('new_purchase_orders').select('status, supplier_confirmed_at').eq('supplier_user_id', uid),
      supabase.from('new_shipments').select('stage').eq('supplier_user_id', uid),
      supabase.from('new_supplier_receivables').select('total_amount, outstanding_amount, payment_state').eq('supplier_user_id', uid),
    ]);
    const firstErr = [ing, req, inq, quo, pos, sh, rec].find((r) => r.error);
    if (firstErr?.error) return fail(firstErr.error.message);
    const ingRows = (ing.data ?? []) as any[];
    const poRows = (pos.data ?? []) as any[];
    const recRows = (rec.data ?? []).filter((r: any) => r.payment_state !== 'CANCELLED') as any[];
    return {
      ok: true,
      data: {
        listings: ingRows.filter((r) => r.is_active).length,
        availableKg: ingRows.filter((r) => r.is_active).reduce((a, r) => a + n(r.available_quantity_kg), 0),
        reservedKg: ingRows.reduce((a, r) => a + n(r.reserved_quantity_kg), 0),
        openRequests: req.count ?? 0, inquiries: inq.count ?? 0, pendingQuotations: quo.count ?? 0,
        newOrders: poRows.filter((r) => ['AWAITING_PAYMENT'].includes(r.status) || (r.status === 'CONFIRMED' && !r.supplier_confirmed_at)).length,
        confirmedOrders: poRows.filter((r) => ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED'].includes(r.status) && r.supplier_confirmed_at).length,
        pendingDeliveries: (sh.data ?? []).filter((r: any) => !['DELIVERED', 'CANCELLED'].includes(r.stage)).length,
        completedOrders: poRows.filter((r) => ['RECEIVED', 'CLOSED'].includes(r.status)).length,
        invoiced: recRows.reduce((a, r) => a + n(r.total_amount), 0),
        outstanding: recRows.reduce((a, r) => a + n(r.outstanding_amount), 0),
      },
    };
  },

  // ------------------------------------------------------------ analytics
  async getAnalytics(from: string, to: string): Promise<Result<any>> {
    if (!supabase) return fail('Backend is not configured.');
    const { data, error } = await supabase.rpc('new_supplier_analytics', { p_from: from, p_to: to });
    if (error) return fail(error.message);
    return { ok: true, data };
  },
};
