// Pure rules for the supplier operations screens (orders, deliveries, invoices, godown stock). No I/O, fully unit-tested.
// The database enforces the same rules (new_ship_advance, new_supplier_generate_invoice, ...); these helpers drive the UI only.

export const SHIPMENT_STAGES = [
  'PREPARING',
  'ORDER_PREPARED',
  'PACKAGING_COMPLETED',
  'READY_FOR_DISPATCH',
  'DISPATCHED',
  'IN_TRANSIT',
  'REACHED_DESTINATION',
  'DELIVERED',
] as const;
export type ShipmentStage = (typeof SHIPMENT_STAGES)[number] | 'CANCELLED';

export const SHIPMENT_STAGE_LABEL: Record<ShipmentStage, string> = {
  PREPARING: 'Preparing',
  ORDER_PREPARED: 'Order prepared',
  PACKAGING_COMPLETED: 'Packaging completed',
  READY_FOR_DISPATCH: 'Ready for dispatch',
  DISPATCHED: 'Dispatched',
  IN_TRANSIT: 'In transit',
  REACHED_DESTINATION: 'Reached destination',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export function nextShipmentStage(stage: string): ShipmentStage | null {
  const i = SHIPMENT_STAGES.indexOf(stage as (typeof SHIPMENT_STAGES)[number]);
  if (i < 0 || i >= SHIPMENT_STAGES.length - 1) return null;
  return SHIPMENT_STAGES[i + 1];
}

export function canCancelShipment(stage: string): boolean {
  const i = SHIPMENT_STAGES.indexOf(stage as (typeof SHIPMENT_STAGES)[number]);
  return i >= 0 && i < SHIPMENT_STAGES.indexOf('DISPATCHED');
}

export interface StageDetails {
  transporterName?: string;
  vehicleNumber?: string;
  trackingReference?: string;
  preparedQuantity?: string;
  shipmentQuantity?: number;
  proofPath?: string | null;
  existingProofOfDelivery?: string | null;
}

/** Returns an error message, or null when the details are enough to move to `toStage`. */
export function validateStageDetails(toStage: string, d: StageDetails): string | null {
  if (toStage === 'ORDER_PREPARED' && d.preparedQuantity?.trim()) {
    const n = Number(d.preparedQuantity);
    if (!Number.isFinite(n) || n < 0) return 'Prepared quantity must be a valid number.';
    if (d.shipmentQuantity != null && n > d.shipmentQuantity) return 'Prepared quantity cannot exceed the shipment quantity.';
  }
  if (toStage === 'DISPATCHED') {
    if (!d.transporterName?.trim()) return 'Enter the transporter name before dispatch.';
    if (!d.trackingReference?.trim() && !d.vehicleNumber?.trim()) return 'Enter a tracking reference or a vehicle number before dispatch.';
  }
  if (toStage === 'DELIVERED' && !d.proofPath && !d.existingProofOfDelivery) {
    return 'Attach proof of delivery before marking the shipment delivered.';
  }
  return null;
}

export type SupplierOrderBucket = 'NEW' | 'CONFIRMED' | 'PREPARING' | 'COMPLETED' | 'CANCELLED';

export interface OrderLike {
  status: string;
  supplierConfirmedAt?: string | null;
}
export interface ShipmentLike {
  stage: string;
  quantity: number;
}

/** Supplier order tab for a purchase order: NEW -> CONFIRMED -> PREPARING -> COMPLETED. */
export function classifySupplierOrder(po: OrderLike, shipments: ShipmentLike[] = []): SupplierOrderBucket {
  const status = String(po.status).toUpperCase();
  if (status === 'CANCELLED') return 'CANCELLED';
  if (status === 'RECEIVED' || status === 'CLOSED') return 'COMPLETED';
  if (status === 'AWAITING_PAYMENT') return 'NEW';
  if (!po.supplierConfirmedAt) return 'NEW';
  const active = shipments.filter((s) => s.stage !== 'CANCELLED');
  if (active.length === 0 && status === 'CONFIRMED') return 'CONFIRMED';
  return 'PREPARING';
}

export function plannedShipmentQuantity(shipments: ShipmentLike[]): number {
  return shipments.filter((s) => s.stage !== 'CANCELLED').reduce((sum, s) => sum + Number(s.quantity || 0), 0);
}
export function remainingToShip(orderQuantity: number, shipments: ShipmentLike[]): number {
  return Math.max(0, Number((Number(orderQuantity) - plannedShipmentQuantity(shipments)).toFixed(3)));
}

export function validateNewShipmentQuantity(raw: string, remaining: number): string | null {
  const n = Number(raw);
  if (!raw.trim() || !Number.isFinite(n) || n <= 0) return 'Enter a shipment quantity greater than zero.';
  if (n > remaining) return `Only ${remaining} is left to ship on this order.`;
  return null;
}

/** Invoice maths. Tax rate must be supplied by the supplier; it is never assumed. */
/** Billable quantity, mirroring new_supplier_generate_invoice: after inspection the accepted quantity is billed
 *  (rejected material is not); before any receipt the ordered quantity. Null when inspection accepted nothing. */
export function billableInvoiceQuantity(
  po: { quantity: number; receivedQuantity?: number | null; acceptedQuantity?: number | null },
  alreadyBilled = 0
): number | null {
  // Mirrors new_supplier_generate_invoice: invoices are issued only after inspection, for accepted quantity
  // that is not already on a (non-cancelled) invoice. Rejected quantity is never billable.
  const received = Number(po.receivedQuantity ?? 0);
  if (!(received > 0)) return null;
  const remaining = Math.round((Number(po.acceptedQuantity ?? 0) - Number(alreadyBilled || 0)) * 1000) / 1000;
  return remaining > 0 ? remaining : null;
}

/** Purchase orders the supplier may decline: unpaid and awaiting payment, or on credit with nothing received and no
 *  shipment past preparation. Mirrors the CANCELLED rule in new_po_update_status. */
export function canSupplierDeclinePo(po: { status: string; paymentStatus: string; receivedQuantity?: number | null }): boolean {
  if (po.status === 'AWAITING_PAYMENT') return po.paymentStatus === 'UNPAID';
  return po.status === 'CONFIRMED' && po.paymentStatus === 'CREDIT' && Number(po.receivedQuantity ?? 0) === 0;
}

export function computeInvoiceTotals(subtotal: number, taxRatePct: number) {
  if (!Number.isFinite(subtotal) || subtotal <= 0) return null;
  if (!Number.isFinite(taxRatePct) || taxRatePct < 0 || taxRatePct > 100) return null;
  const tax = Math.round(subtotal * taxRatePct) / 100;
  return { subtotal, tax, total: Number((subtotal + tax).toFixed(2)) };
}

export type PaymentState = 'PAID' | 'PARTIALLY_PAID' | 'UNPAID' | 'OVERDUE' | 'CANCELLED';
export const PAYMENT_STATE_LABEL: Record<PaymentState, { label: string; tone: 'green' | 'amber' | 'red' | 'grey' }> = {
  PAID: { label: 'Paid', tone: 'green' },
  PARTIALLY_PAID: { label: 'Partially paid', tone: 'amber' },
  UNPAID: { label: 'Unpaid', tone: 'grey' },
  OVERDUE: { label: 'Overdue', tone: 'red' },
  CANCELLED: { label: 'Cancelled', tone: 'grey' },
};

export function validateReceiptInput(amountRaw: string, outstanding: number): string | null {
  const n = Number(amountRaw);
  if (!amountRaw.trim() || !Number.isFinite(n) || n <= 0) return 'Enter a receipt amount greater than zero.';
  if (n > outstanding) return `Receipt cannot exceed the outstanding amount (Rs. ${outstanding.toFixed(2)}).`;
  return null;
}

export interface ReceivableLike {
  total_amount: number | string;
  outstanding_amount: number | string;
  amount_received: number | string;
  payment_state: string;
}
export function summariseReceivables(rows: ReceivableLike[]) {
  const live = rows.filter((r) => r.payment_state !== 'CANCELLED');
  const sum = (f: (r: ReceivableLike) => number | string) => live.reduce((a, r) => a + Number(f(r) || 0), 0);
  return {
    invoiced: sum((r) => r.total_amount),
    received: sum((r) => r.amount_received),
    outstanding: sum((r) => r.outstanding_amount),
    overdueCount: live.filter((r) => r.payment_state === 'OVERDUE').length,
    overdueAmount: live.filter((r) => r.payment_state === 'OVERDUE').reduce((a, r) => a + Number(r.outstanding_amount || 0), 0),
  };
}

/** Godown transfer form validation. */
export function validateTransferInput(qtyRaw: string, availableKg: number, sameGodown: boolean): string | null {
  if (sameGodown) return 'Choose a different destination godown.';
  const n = Number(qtyRaw);
  if (!qtyRaw.trim() || !Number.isFinite(n) || n <= 0) return 'Enter a transfer quantity greater than zero.';
  if (n > availableKg) return `Only ${availableKg} kg is available to transfer. Reserved stock cannot be moved.`;
  return null;
}

/** Percentages for analytics; null when there is no data (never a made-up number). */
export function ratePct(part: number, whole: number): number | null {
  if (!whole || whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export const GODOWN_PHOTO_LIMIT = 6;
const GODOWN_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A godown photo path must sit in the signed-in supplier's own product-photos folder. */
export function isOwnGodownPhotoPath(uid: string, path: unknown): boolean {
  return typeof path === 'string' && GODOWN_UUID_RE.test(uid) && path.startsWith(`${uid}/product-photos/`)
    && !path.includes('..') && path.length <= 300;
}
