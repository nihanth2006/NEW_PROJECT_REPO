// AUTO-GENERATED from services/newCustomerOrderMapper.ts by supabase/scripts/new_sync_edge_shared.mjs — do not edit here.
// Pure mapping of Supabase customer-order rows into the app's ManagedCustomerOrder shape.
// Shared by the client service (direct RLS reads) and the Supabase Edge Functions
// (synced to supabase/functions/_shared by supabase/scripts/new_sync_edge_shared.mjs).
import {
  buildAuthoritativeInvoiceSnapshot,
  buildOrderTrackingTimeline,
  formatWeightFromGrams,
  generateInvoiceNumber,
  getOrderStatusLabel,
  normalizeOrderStatus,
  parseSizeWeightGrams,
  type AuthoritativeInvoiceSnapshot,
  type ManagedCustomerOrder,
  type OrderBatchAllocationSummary,
  type OrderFulfillmentSegment,
  type OrderItemSnapshot,
  type OrderStatusHistoryEntry,
  type RoutingStatus,
} from './newCustomerOrderRules.ts';

export function mapRawOrderRowToManaged(
  row: any,
  extra?: {
    orderItems?: any[];
    allocations?: any[];
    history?: any[];
    fulfillments?: any[];
  }
): ManagedCustomerOrder {
  const status = normalizeOrderStatus(row.status);
  const rawItems: any[] =
    Array.isArray(row.items) && row.items.length > 0
      ? row.items
      : Array.isArray(extra?.orderItems)
      ? extra.orderItems
      : [];

  const allocations: OrderBatchAllocationSummary[] = (extra?.allocations ?? []).map((a: any) => ({
    id: String(a.id),
    orderId: String(a.order_id),
    orderNumber: String(a.order_number || row.order_number || row.id),
    preservationRecordId: String(a.preservation_record_id || ''),
    batchCode: String(a.batch_code || a.preservation_batch_code || ''),
    productionBatchId: a.production_batch_id ?? null,
    productId: String(a.product_id || ''),
    productName: String(a.product_name || ''),
    preservationStartDate: String(a.preservation_start_date || ''),
    allocatedQuantityKg: Number(a.allocated_quantity_kg ?? 0),
    unit: String(a.unit || 'kg'),
    allocationStatus: (a.allocation_status || 'ALLOCATED') as any,
    dispatchReference: String(a.dispatch_reference || ''),
    allocatedAt: String(a.allocated_at || a.created_at || ''),
    dispatchedAt: a.dispatched_at ?? null,
    restoredAt: a.restored_at ?? null,
  }));

  const dbItemByKey = new Map<string, any>();
  for (const oi of extra?.orderItems ?? []) {
    const pid = String(oi.product_id ?? '');
    const sl = String(oi.size_label ?? '500 g');
    if (pid) dbItemByKey.set(`${pid}::${sl}`, oi);
  }

  const items: OrderItemSnapshot[] = rawItems.map((it: any) => {
    const productId = String(it.productId ?? it.product_id ?? '');
    const sizeLabel = String(it.sizeLabel ?? it.size_label ?? '500 g');
    const oi = dbItemByKey.get(`${productId}::${sizeLabel}`);
    const qty = Math.max(1, Math.floor(Number(it.quantity ?? 1)));
    const unitPrice = Math.max(0, Math.round(Number(it.unitPrice ?? it.unit_price ?? 0)));
    const weightGrams = Number(it.weightGrams ?? it.weight_grams ?? parseSizeWeightGrams(sizeLabel));
    const allocMatch = allocations.find(
      (a) =>
        (a.productId && productId && a.productId === productId) ||
        (a.productName &&
          (it.name || it.product_name) &&
          a.productName.toLowerCase() === String(it.name || it.product_name).toLowerCase())
    );

    const resolvedBatchNumber =
      it.batchNumber ??
      it.batch_number ??
      oi?.batch_number ??
      (allocMatch?.batchCode ? allocMatch.batchCode : null);

    return {
      productId,
      name: String(it.name ?? it.product_name ?? oi?.product_name ?? 'Pickle Jar'),
      maker: String(it.maker ?? oi?.maker ?? 'MA INTI PACHALLU'),
      sizeLabel,
      weightGrams,
      unitPrice,
      quantity: qty,
      lineTotal: Number(it.lineTotal ?? it.line_total ?? oi?.item_subtotal ?? unitPrice * qty),
      image: String(it.image ?? oi?.image ?? ''),
      manufacturerId: it.manufacturerId ?? it.manufacturer_id ?? oi?.manufacturer_id ?? row.manufacturer_id ?? null,
      manufacturerProfileId:
        it.manufacturerProfileId ?? it.manufacturer_profile_id ?? oi?.manufacturer_profile_id ?? null,
      fulfillmentId: it.fulfillmentId ?? it.fulfillment_id ?? oi?.fulfillment_id ?? null,
      routingStatus: (it.routingStatus ?? it.routing_status ?? oi?.routing_status ?? 'ROUTED') as RoutingStatus,
      batchId: it.batchId ?? it.batch_id ?? oi?.batch_id ?? allocMatch?.productionBatchId ?? null,
      batchNumber: resolvedBatchNumber ? String(resolvedBatchNumber) : null,
      preservationRecordId:
        it.preservationRecordId ??
        it.preservation_record_id ??
        oi?.preservation_record_id ??
        allocMatch?.preservationRecordId ??
        null,
      itemStatus: it.itemStatus ?? it.item_status ?? oi?.item_status ?? status,
    };
  });

  const rawFulfillments =
    Array.isArray(extra?.fulfillments) && extra.fulfillments.length > 0
      ? extra.fulfillments
      : Array.isArray(row.fulfillments)
      ? row.fulfillments
      : [];

  const fulfillments: OrderFulfillmentSegment[] = rawFulfillments.map((f: any) => {
    const fId = String(f.id ?? '');
    const fMfgId = f.manufacturer_id ?? f.manufacturerId ?? null;
    const fStatus = normalizeOrderStatus(f.fulfillment_status ?? f.fulfillmentStatus ?? row.status);
    const fItems = items.filter(
      (it) => (it.fulfillmentId && it.fulfillmentId === fId) || (fMfgId ? it.manufacturerId === fMfgId : !it.manufacturerId)
    );
    const fTimeline = buildOrderTrackingTimeline({
      status: fStatus,
      createdAt: String(f.created_at ?? row.created_at ?? new Date().toISOString()),
      confirmedAt: f.confirmed_at ?? f.confirmedAt ?? null,
      preparingAt: f.preparing_at ?? f.preparingAt ?? null,
      readyForDispatchAt: f.ready_for_dispatch_at ?? f.readyForDispatchAt ?? null,
      pickedUpAt: f.picked_up_at ?? f.pickedUpAt ?? null,
      dispatchedAt: f.dispatched_at ?? f.dispatchedAt ?? null,
      outForDeliveryAt: f.out_for_delivery_at ?? f.outForDeliveryAt ?? null,
      deliveredAt: f.delivered_at ?? f.deliveredAt ?? null,
      cancelledAt: f.cancelled_at ?? f.cancelledAt ?? null,
      rejectedAt: f.rejected_at ?? f.rejectedAt ?? null,
      returnedAt: f.returned_at ?? f.returnedAt ?? null,
      courierPartner: f.courier_partner ?? f.courierPartner ?? null,
      trackingId: f.tracking_id ?? f.trackingId ?? null,
      deliveryConfirmationSource: f.delivery_confirmation_source ?? f.deliveryConfirmationSource ?? null,
      deliveryProofNote: f.delivery_proof_note ?? f.deliveryProofNote ?? null,
    });
    return {
      id: fId,
      orderId: String(f.order_id ?? f.orderId ?? row.id),
      orderNumber: String(f.order_number ?? f.orderNumber ?? row.order_number ?? row.id),
      manufacturerId: fMfgId,
      manufacturerProfileId: f.manufacturer_profile_id ?? f.manufacturerProfileId ?? fMfgId,
      manufacturerName: String(
        f.manufacturer_name ??
          f.manufacturerName ??
          (fMfgId ? 'MA INTI PACHALLU Partner' : 'Awaiting Admin Assignment')
      ),
      routingStatus: (f.routing_status ?? f.routingStatus ?? (fMfgId ? 'ROUTED' : 'PENDING_ADMIN_RESOLUTION')) as RoutingStatus,
      fulfillmentStatus: fStatus,
      statusLabel: getOrderStatusLabel(fStatus),
      itemCount: Number(f.item_count ?? f.itemCount ?? fItems.length),
      totalWeightGrams: Number(
        f.total_weight_grams ??
          f.totalWeightGrams ??
          fItems.reduce((s, it) => s + it.weightGrams * it.quantity, 0)
      ),
      subtotal: Number(f.subtotal ?? 0),
      discount: Number(f.discount ?? 0),
      tax: Number(f.tax ?? 0),
      deliveryCharge: Number(f.delivery_charge ?? f.deliveryCharge ?? 0),
      total: Number(f.total ?? 0),
      expectedDeliveryDate: String(f.expected_delivery_date ?? f.expectedDeliveryDate ?? row.expected_date ?? ''),
      courierPartner: String(f.courier_partner ?? f.courierPartner ?? ''),
      trackingId: String(f.tracking_id ?? f.trackingId ?? ''),
      dispatchNotes: String(f.dispatch_notes ?? f.dispatchNotes ?? ''),
      deliveryConfirmationSource: String(f.delivery_confirmation_source ?? f.deliveryConfirmationSource ?? ''),
      deliveryProofNote: String(f.delivery_proof_note ?? f.deliveryProofNote ?? ''),
      confirmedAt: f.confirmed_at ?? f.confirmedAt ?? null,
      preparingAt: f.preparing_at ?? f.preparingAt ?? null,
      readyForDispatchAt: f.ready_for_dispatch_at ?? f.readyForDispatchAt ?? null,
      pickedUpAt: f.picked_up_at ?? f.pickedUpAt ?? null,
      dispatchedAt: f.dispatched_at ?? f.dispatchedAt ?? null,
      outForDeliveryAt: f.out_for_delivery_at ?? f.outForDeliveryAt ?? null,
      deliveredAt: f.delivered_at ?? f.deliveredAt ?? null,
      cancelledAt: f.cancelled_at ?? f.cancelledAt ?? null,
      rejectedAt: f.rejected_at ?? f.rejectedAt ?? null,
      returnedAt: f.returned_at ?? f.returnedAt ?? null,
      items: fItems,
      timeline: fTimeline,
    };
  });

  const statusHistory: OrderStatusHistoryEntry[] = (extra?.history ?? []).map((h: any) => ({
    id: String(h.id),
    orderId: String(h.order_id),
    fromStatus: h.from_status ?? null,
    toStatus: String(h.to_status),
    actorRole: String(h.actor_role || 'system'),
    actorUserId: h.actor_user_id ?? null,
    notes: h.notes ? String(h.notes) : undefined,
    metadata: typeof h.metadata === 'object' && h.metadata ? h.metadata : undefined,
    createdAt: String(h.created_at ?? ''),
  }));

  const totalWeightGrams = items.reduce((s, it) => s + it.weightGrams * it.quantity, 0);
  const createdAt = String(row.created_at ?? new Date().toISOString());
  const orderNumber = String(row.order_number || row.id);
  const invoiceNumber = String(row.invoice_number || generateInvoiceNumber(orderNumber));

  const timeline = buildOrderTrackingTimeline({
    status,
    createdAt,
    confirmedAt: row.confirmed_at ?? null,
    preparingAt: row.preparing_at ?? null,
    readyForDispatchAt: row.ready_for_dispatch_at ?? null,
    pickedUpAt: row.picked_up_at ?? null,
    dispatchedAt: row.dispatched_at ?? null,
    outForDeliveryAt: row.out_for_delivery_at ?? null,
    deliveredAt: row.delivered_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    rejectedAt: row.rejected_at ?? null,
    returnedAt: row.returned_at ?? null,
    courierPartner: row.courier_partner ?? null,
    trackingId: row.tracking_id ?? null,
    deliveryConfirmationSource: row.delivery_confirmation_source ?? null,
    deliveryProofNote: row.delivery_proof_note ?? null,
  });

  return {
    id: String(row.id),
    orderNumber,
    checkoutGroupId: row.checkout_group_id ?? null,
    customerId: String(row.user_id ?? ''),
    customerProfileId: row.customer_profile_id ?? row.user_id ?? null,
    customerName: String(row.customer_name || 'Customer'),
    customerPhone: String(row.customer_phone || ''),
    customerEmail: String(row.customer_email || ''),
    manufacturerId: row.manufacturer_id ?? null,
    manufacturerProfileId: row.manufacturer_profile_id ?? null,
    manufacturerName: String(
      row.manufacturer_name ||
        (fulfillments.length > 1
          ? `${fulfillments.length} Manufacturers`
          : fulfillments[0]?.manufacturerName) ||
        items[0]?.maker ||
        'MA INTI PACHALLU Partner'
    ),
    fulfillmentId: row.fulfillmentId ?? row.fulfillment_id ?? fulfillments[0]?.id ?? null,
    routingStatus: (row.routing_status ??
      row.routingStatus ??
      (fulfillments.some((f) => f.routingStatus === 'PENDING_ADMIN_RESOLUTION')
        ? 'PENDING_ADMIN_RESOLUTION'
        : 'ROUTED')) as RoutingStatus,
    fulfillmentCount: Number(row.fulfillment_count ?? row.fulfillmentCount ?? (fulfillments.length || 1)),
    fulfillments: fulfillments.length > 0 ? fulfillments : undefined,
    status,
    statusLabel: getOrderStatusLabel(status),
    paymentMethod: String(row.payment_method || 'Razorpay'),
    paymentStatus: String(row.payment_status || 'PENDING'),
    transactionRef: String(row.razorpay_payment_id || row.transaction_ref || ''),
    deliveryAddress: String(row.address || ''),
    dateLabel: String(row.date_label || createdAt.slice(0, 10)),
    expectedDate: String(row.expected_date || ''),
    items,
    subtotal: Number(row.subtotal ?? 0),
    deliveryCharge: Number(row.delivery_charge ?? 0),
    discount: Number(row.discount ?? 0),
    tax: Number(row.tax ?? 0),
    total: Number(row.total ?? 0),
    totalWeightGrams,
    totalWeightLabel: formatWeightFromGrams(totalWeightGrams),
    invoiceNumber,
    courierPartner: String(row.courier_partner || ''),
    trackingId: String(row.tracking_id || ''),
    dispatchNotes: String(row.dispatch_notes || ''),
    deliveryConfirmationSource: String(row.delivery_confirmation_source || ''),
    deliveryProofNote: String(row.delivery_proof_note || ''),
    createdAt,
    confirmedAt: row.confirmed_at ?? null,
    preparingAt: row.preparing_at ?? null,
    readyForDispatchAt: row.ready_for_dispatch_at ?? null,
    pickedUpAt: row.picked_up_at ?? null,
    dispatchedAt: row.dispatched_at ?? null,
    outForDeliveryAt: row.out_for_delivery_at ?? null,
    deliveredAt: row.delivered_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    rejectedAt: row.rejected_at ?? null,
    returnedAt: row.returned_at ?? null,
    timeline,
    batchAllocations: allocations.length > 0 ? allocations : undefined,
    statusHistory: statusHistory.length > 0 ? statusHistory : undefined,
  };
}

export function buildFallbackInvoice(order: ManagedCustomerOrder, existingRow?: any): AuthoritativeInvoiceSnapshot {
  if (existingRow?.invoice_snapshot && typeof existingRow.invoice_snapshot === 'object') {
    return existingRow.invoice_snapshot as AuthoritativeInvoiceSnapshot;
  }
  return buildAuthoritativeInvoiceSnapshot({
    invoiceNumber: order.invoiceNumber,
    orderId: order.id,
    orderNumber: order.orderNumber,
    invoiceDate: order.createdAt,
    manufacturer: {
      businessName: order.manufacturerName,
    },
    customer: {
      name: order.customerName,
      phone: order.customerPhone,
      email: order.customerEmail,
      deliveryAddress: order.deliveryAddress,
    },
    items: order.items,
    subtotal: order.subtotal,
    taxAmount: order.tax,
    deliveryCharge: order.deliveryCharge,
    discountAmount: order.discount,
    grandTotal: order.total,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    transactionRef: order.transactionRef,
  });
}
