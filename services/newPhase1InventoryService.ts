import { SupplierOrder, ManufacturerInventoryLot } from '@/types';
import { supabase } from '@/lib/supabase';

export interface MaterialReceiptInput {
  purchaseOrderId: string;
  supplierId?: string;
  supplierName?: string;
  ingredientName: string;
  receivedQuantity: number;
  acceptedQuantity: number;
  rejectedQuantity: number;
  unit: string;
  purchasePrice: number;
  supplierLotNumber?: string;
  expiryDate?: string;
  qualityInspectionStatus: 'Accepted' | 'Partially Accepted' | 'Rejected' | 'Awaiting Inspection';
  storageLocation: string;
  receivedBy: string;
  rejectionReason?: string;
  inspectionNotes?: string;
  idempotencyKey?: string;
}

export interface ReceivingQueueOrder extends SupplierOrder {
  supplierUserId?: string;
  poNumber?: string;
  paymentStatus?: string;
  sourceRequirementId?: string | null;
  hasPurchaseOrder: boolean;
  canConfirmPo: boolean;
  canConfirmArrival: boolean;
  canInspectAndReceive: boolean;
  receivingMode: string;
  receivingStatusLabel: string;
  receivedQuantity?: number;
  acceptedQuantity?: number;
  rejectedQuantity?: number;
  materialReceivingStatus?: string;
  storageLocation?: string;
  remainingPendingQuantity: number;
  dispatchVehicleRef?: string | null;
  dispatchNotes?: string | null;
  dispatchedAt?: string | null;
  deliveredAt?: string | null;
  receipts?: Array<{
    id: string;
    receivedQuantity: number;
    acceptedQuantity: number;
    rejectedQuantity: number;
    remainingPendingQuantity: number;
    inspectionStatus: string;
    rejectionReason?: string | null;
    inspectionNotes?: string;
    inspectorName?: string;
    receivedAt: string;
  }>;
}

function receivingModeFor(status: string): string {
  switch (status) {
    case 'DISPATCHED': return 'READY_FOR_INSPECTION';
    case 'PARTIALLY_RECEIVED': return 'PARTIALLY_RECEIVED_CONTINUE';
    case 'RECEIVED':
    case 'CLOSED': return 'FULLY_RECEIVED';
    case 'AWAITING_PAYMENT':
    case 'CONFIRMED': return 'AWAITING_SUPPLIER_DISPATCH';
    default: return 'BLOCKED';
  }
}

const STATUS_LABEL: Record<string, string> = {
  AWAITING_PAYMENT: 'Awaiting payment / credit',
  CONFIRMED: 'Confirmed — awaiting dispatch',
  DISPATCHED: 'Dispatched — ready to receive',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Fully received',
  CLOSED: 'Closed',
  CANCELLED: 'Cancelled',
};

/** Maps a new_purchase_orders row (RLS-scoped to the caller) to the receiving-queue shape. */
function mapPoRow(o: any): ReceivingQueueOrder {
  const ordered = Number(o.quantity ?? 0);
  const received = Number(o.received_quantity ?? 0);
  const accepted = Number(o.accepted_quantity ?? 0);
  const status = String(o.status ?? 'CONFIRMED');
  const mode = receivingModeFor(status);
  return {
    id: String(o.id),
    ownerId: String(o.manufacturer_user_id ?? ''),
    fpoId: String(o.supplier_user_id ?? ''),
    supplierUserId: String(o.supplier_user_id ?? ''),
    fpoName: String(o.supplier_name || ''),
    poNumber: String(o.po_number ?? ''),
    paymentStatus: String(o.payment_status ?? ''),
    requestId: o.requirement_id ? String(o.requirement_id) : o.open_request_id ? String(o.open_request_id) : undefined,
    sourceRequirementId: o.requirement_id ? String(o.requirement_id) : null,
    ingredientId: undefined,
    manufacturerName: String(o.manufacturer_name || ''),
    address: String(o.delivery_location || ''),
    createdDate: o.created_at ? String(o.created_at).slice(0, 10) : '',
    deliveryBy: o.expected_delivery_date ? String(o.expected_delivery_date) : '',
    ingredientName: String(o.material_name ?? ''),
    grade: String(o.quality_grade ?? ''),
    lotId: '',
    quantityKg: ordered,
    unit: (o.unit || 'kg') as any,
    pricePerKg: Number(o.price_per_unit ?? 0),
    deliveryCharge: 0,
    totalValue: Number(o.total_amount ?? 0),
    paymentTerms: o.payment_terms === 'CREDIT' && o.credit_days ? `Credit ${o.credit_days} days` : String(o.payment_terms ?? ''),
    status: status as any,
    image: '',
    receivedQuantity: received,
    acceptedQuantity: accepted,
    rejectedQuantity: Number(o.rejected_quantity ?? 0),
    remainingPendingQuantity: Math.max(0, ordered - accepted),
    materialReceivingStatus: (STATUS_LABEL[status] ?? status) as any,
    storageLocation: '',
    hasPurchaseOrder: true,
    canConfirmPo: false,
    canConfirmArrival: false,
    canInspectAndReceive: status === 'DISPATCHED' || status === 'PARTIALLY_RECEIVED',
    receivingMode: mode,
    receivingStatusLabel: STATUS_LABEL[status] ?? status,
    dispatchVehicleRef: o.dispatch_reference ?? null,
    dispatchNotes: null,
    dispatchedAt: o.dispatched_at ?? null,
    deliveredAt: null,
    receipts: [],
  };
}

/** Procurement + raw stock via Supabase tables/RPCs only (new_purchase_orders, new_receive_material, new_raw_material_*). */
export const newPhase1InventoryService = {
  async getPurchaseOrders(_role: 'manufacturer' | 'supplier' = 'manufacturer'): Promise<ReceivingQueueOrder[]> {
    if (!supabase) return [];
    const { data, error } = await supabase.from('new_purchase_orders').select('*').order('created_at', { ascending: false });
    if (error || !data) return [];
    return data.map(mapPoRow);
  },

  /** POs that are, or will soon be, physically received (confirmed onward). */
  async getReceivingQueue(): Promise<ReceivingQueueOrder[]> {
    const all = await this.getPurchaseOrders('manufacturer');
    return all.filter((o) => ['CONFIRMED', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED'].includes(String(o.status)));
  },

  async updatePurchaseOrderStatus(
    poId: string,
    status: string,
    meta?: { vehicleRef?: string; notes?: string }
  ): Promise<{ ok: boolean; error?: string; purchaseOrder?: ReceivingQueueOrder }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    if (status === 'DELIVERED' || status === 'RECEIVED') {
      return { ok: false, error: 'Delivery is recorded through the inspection form. Only the accepted quantity enters stock, and a PO is never auto-marked received.' };
    }
    const { data, error } = await supabase.rpc('new_po_update_status', {
      p_purchase_order_id: poId,
      p_status: status,
      p_note: meta?.notes ?? '',
      p_dispatch_reference: meta?.vehicleRef ?? null,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true, purchaseOrder: data ? mapPoRow(data) : undefined };
  },

  async receiveMaterial(
    input: MaterialReceiptInput
  ): Promise<{
    ok: boolean;
    error?: string;
    idempotentReplay?: boolean;
    addedInventoryQty?: number;
    remainingPendingQty?: number;
    lotCode?: string | null;
    purchaseOrder?: ReceivingQueueOrder;
  }> {
    if (!supabase) return { ok: false, error: 'Backend is not configured.' };
    const { data, error } = await supabase.rpc('new_receive_material', {
      p_purchase_order_id: input.purchaseOrderId,
      p_accepted_quantity: input.acceptedQuantity,
      p_rejected_quantity: input.rejectedQuantity,
      p_rejection_reason: input.rejectionReason || null,
      p_quality_grade: '',
      p_supplier_batch_ref: input.supplierLotNumber || null,
      // Expiry is only stored when the supplier/inspector actually provides one; it is never invented.
      p_expiry_date: input.expiryDate || null,
      p_storage_location: input.storageLocation || '',
      p_delivery_note: input.inspectionNotes || '',
      p_photo_paths: [],
    });
    if (error) return { ok: false, error: error.message };
    const { data: po } = await supabase.from('new_purchase_orders').select('*').eq('id', input.purchaseOrderId).maybeSingle();
    const mapped = po ? mapPoRow(po) : undefined;
    return {
      ok: true,
      addedInventoryQty: Number(data?.acceptedQuantity ?? input.acceptedQuantity),
      remainingPendingQty: mapped?.remainingPendingQuantity ?? 0,
      lotCode: data?.lotCode ?? null,
      purchaseOrder: mapped,
    };
  },

  async getManufacturerInventory(): Promise<{ lots: ManufacturerInventoryLot[]; ledger: any[] }> {
    if (!supabase) return { lots: [], ledger: [] };
    const [lotRes, ledRes] = await Promise.all([
      supabase.from('new_raw_material_lots').select('*').order('received_at', { ascending: true }),
      supabase.from('new_raw_material_ledger').select('*').order('created_at', { ascending: false }).limit(200),
    ]);
    const lots: ManufacturerInventoryLot[] = (lotRes.data ?? []).map((r: any) => ({
      id: String(r.id),
      materialName: String(r.material_name ?? ''),
      supplierName: String(r.supplier_name || 'Verified Supplier'),
      lotId: String(r.lot_code ?? ''),
      availableQty: Number(r.on_hand_quantity ?? 0) - Number(r.reserved_quantity ?? 0),
      reservedQty: Number(r.reserved_quantity ?? 0),
      unit: (r.unit || 'kg') as any,
      purchaseDate: '',
      dispatchDate: undefined,
      receivedDate: r.received_at ? String(r.received_at).slice(0, 10) : '',
      inspectionDate: r.received_at ? String(r.received_at).slice(0, 10) : '',
      acceptanceDate: r.received_at ? String(r.received_at).slice(0, 10) : undefined,
      expiryDate: r.expiry_date ? String(r.expiry_date).slice(0, 10) : undefined,
      qualityStatus: r.status === 'QUARANTINE' ? 'Rejected' : 'Accepted',
      storageLocation: r.storage_location ?? '',
    }));
    const delta = (type: string, q: number) =>
      type === 'RECEIVED' || type === 'ADJUSTED' ? q : type === 'WASTED' || type === 'RETURNED' || type === 'CONSUMED' ? -q : 0;
    const ledger = (ledRes.data ?? []).map((r: any) => {
      const q = Number(r.quantity ?? 0);
      const after = Number(r.on_hand_after ?? 0);
      return {
        id: String(r.id),
        ingredient_name: r.material_key,
        transaction_type: r.entry_type,
        quantity: Math.abs(q),
        unit: 'kg',
        reference_id: r.ref_id ?? null,
        previous_balance: after - delta(String(r.entry_type), q),
        new_balance: after,
        created_at: r.created_at,
      };
    });
    return { lots, ledger };
  },
};
