export type NewPoDeliveryRow = {
  id: string; po_number: string; supplier_name: string; material_name: string; quantity: number; unit: string; status: string;
  expected_delivery_date: string | null; dispatch_reference: string | null; dispatched_at: string | null;
  received_quantity: number; accepted_quantity: number; rejected_quantity: number;
};

/** Delivery status is derived from the purchase order lifecycle. There is NO GPS or carrier tracking. */
export const NEW_DELIVERY_STAGE: Record<string, { label: string; tone: 'amber' | 'blue' | 'green' | 'red' | 'grey' }> = {
  AWAITING_PAYMENT: { label: 'Awaiting payment', tone: 'grey' },
  CONFIRMED: { label: 'Confirmed · not dispatched', tone: 'amber' },
  DISPATCHED: { label: 'Dispatched by supplier', tone: 'blue' },
  PARTIALLY_RECEIVED: { label: 'Partially received', tone: 'amber' },
  RECEIVED: { label: 'Received', tone: 'green' },
  CLOSED: { label: 'Closed', tone: 'green' },
  CANCELLED: { label: 'Cancelled', tone: 'red' },
};

