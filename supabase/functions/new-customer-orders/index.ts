// PicklePro · new-customer-orders Edge Function
// Single entry point used by services/newCustomerOrderService.ts. Every action authenticates the caller here;
// all writes go through SECURITY DEFINER PostgreSQL functions that re-validate ownership, prices, stock and
// status transitions inside one transaction (the frontend is never trusted for prices, totals or ownership).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';
import {
  CORS_HEADERS,
  HttpError,
  callRpc,
  getAdminClient,
  handleError,
  hasRole,
  isApprovedManufacturer,
  json,
  preflight,
  readBody,
  requireUser,
} from '../_shared/newEdgeCommon.ts';
import { processPendingRefundsForOrder, processRefund } from '../_shared/newRazorpay.ts';
import { buildFallbackInvoice, mapRawOrderRowToManaged } from '../_shared/newCustomerOrderMapper.ts';
import { groupBy, loadFullOrders } from '../_shared/newOrderLoad.ts';
import {
  buildAuthoritativeInvoiceSnapshot,
  filterManufacturerCustomerOrders,
  normalizeOrderStatus,
  type ManagedCustomerOrder,
} from '../_shared/newCustomerOrderRules.ts';

const ADMIN_ROLES = ['verification_admin', 'super_admin'];

type Ctx = {
  req: Request;
  body: Record<string, any>;
  userId: string;
  userClient: SupabaseClient;
  admin: SupabaseClient;
};

async function isAdmin(ctx: Ctx) {
  return hasRole(ctx.admin, ctx.userId, ADMIN_ROLES);
}

async function requireAdmin(ctx: Ctx) {
  if (!(await isAdmin(ctx))) throw new HttpError(403, 'Admin access is required.');
}

async function requireManufacturer(ctx: Ctx) {
  if (!(await isApprovedManufacturer(ctx.admin, ctx.userId))) {
    throw new HttpError(403, 'Only approved manufacturers can access customer orders.');
  }
}

// ---------------------------------------------------------------------------------------------
// Loading + mapping
// ---------------------------------------------------------------------------------------------

/**
 * Manufacturer view: only that manufacturer's own visible fulfilments, their own items, their own totals and the
 * delivery snapshot needed to ship. Other manufacturers' items, customer email and payment references are removed.
 */
async function loadManufacturerOrders(ctx: Ctx, onlyFulfillmentId?: string): Promise<ManagedCustomerOrder[]> {
  let q = ctx.admin
    .from('new_manufacturer_order_fulfillments')
    .select('*')
    .eq('manufacturer_id', ctx.userId)
    .eq('visible_to_manufacturer', true)
    .order('created_at', { ascending: false })
    .limit(500);
  if (onlyFulfillmentId) q = q.eq('id', onlyFulfillmentId);
  const { data: fuls, error } = await q;
  if (error) throw new HttpError(500, 'Unable to load customer orders.');
  if (!fuls || fuls.length === 0) return [];
  const fIds = fuls.map((f) => f.id);
  const oIds = Array.from(new Set(fuls.map((f) => String(f.order_id))));
  const [orders, items, allocs, hist] = await Promise.all([
    ctx.admin.from('customer_orders')
      .select('id,user_id,order_number,invoice_number,status,payment_method,payment_status,date_label,expected_date,created_at,delivery_slot_date,delivery_slot_window')
      .in('id', oIds),
    ctx.admin.from('order_items').select('*').in('fulfillment_id', fIds),
    ctx.admin.from('new_batch_allocations').select('*').in('fulfillment_id', fIds),
    ctx.admin.from('new_order_status_history').select('*').in('order_id', oIds).order('created_at', { ascending: true }),
  ]);
  const orderById = new Map((orders.data ?? []).map((o) => [String(o.id), o]));
  const itemsByF = groupBy(items.data, 'fulfillment_id');
  const allocByF = groupBy(allocs.data, 'fulfillment_id');
  const histByO = groupBy(hist.data, 'order_id');

  return fuls.map((f) => {
    const o: any = orderById.get(String(f.order_id)) ?? {};
    const ownItems = (itemsByF.get(String(f.id)) ?? []).map((i) => ({
      productId: i.product_id,
      name: i.product_name,
      maker: i.maker,
      sizeLabel: i.size_label,
      weightGrams: i.weight_grams,
      unitPrice: i.unit_price,
      quantity: i.quantity,
      lineTotal: i.item_subtotal,
      image: i.image,
      manufacturerId: i.manufacturer_id,
      manufacturerProfileId: i.manufacturer_profile_id,
      fulfillmentId: i.fulfillment_id,
      routingStatus: i.routing_status,
      batchId: i.batch_id,
      batchNumber: i.batch_number,
      preservationRecordId: i.preservation_record_id,
      itemStatus: i.item_status,
    }));
    const scopedRow = {
      id: o.id ?? f.order_id,
      user_id: o.user_id,
      order_number: f.order_number,
      invoice_number: o.invoice_number,
      status: f.fulfillment_status,
      payment_method: o.payment_method,
      payment_status: o.payment_status,
      date_label: o.date_label,
      expected_date: f.expected_delivery_date ?? o.expected_date,
      created_at: f.created_at,
      items: ownItems,
      subtotal: f.subtotal,
      discount: f.discount,
      tax: f.tax,
      delivery_charge: f.delivery_charge,
      total: f.total,
      address: f.delivery_address,
      customer_name: f.customer_name,
      customer_phone: f.customer_phone,
      customer_email: '',
      manufacturer_id: f.manufacturer_id,
      manufacturer_name: f.manufacturer_name,
      routing_status: f.routing_status,
      fulfillment_id: f.id,
      fulfillment_count: 1,
      courier_partner: f.courier_partner,
      tracking_id: f.tracking_id,
      dispatch_notes: f.dispatch_notes,
      delivery_confirmation_source: f.delivery_confirmation_source,
      delivery_proof_note: f.delivery_proof_note,
      confirmed_at: f.confirmed_at,
      preparing_at: f.preparing_at,
      ready_for_dispatch_at: f.ready_for_dispatch_at,
      picked_up_at: f.picked_up_at,
      dispatched_at: f.dispatched_at,
      out_for_delivery_at: f.out_for_delivery_at,
      delivered_at: f.delivered_at,
      cancelled_at: f.cancelled_at,
      rejected_at: f.rejected_at,
      returned_at: f.returned_at,
    };
    const history = (histByO.get(String(f.order_id)) ?? []).filter((h) => !h.fulfillment_id || h.fulfillment_id === f.id);
    const mapped = mapRawOrderRowToManaged(scopedRow, {
      allocations: allocByF.get(String(f.id)),
      history,
      fulfillments: [f],
    });
    return {
      ...mapped,
      fulfillmentId: String(f.id),
      rejectionReason: f.rejection_reason ?? null,
      deliverySlotDate: f.delivery_slot_date ?? null,
      deliverySlotWindow: f.delivery_slot_window ?? null,
    } as ManagedCustomerOrder;
  });
}

async function loadOrderForCaller(ctx: Ctx, orderId: string, fulfillmentId?: string): Promise<{ order: ManagedCustomerOrder; scope: 'customer' | 'manufacturer' | 'admin'; row?: any }> {
  if (!orderId) throw new HttpError(400, 'orderId is required.');
  const { data: own } = await ctx.userClient.from('customer_orders').select('*').eq('id', orderId).eq('user_id', ctx.userId).maybeSingle();
  if (own) {
    const [order] = await loadFullOrders(ctx.userClient, [own]);
    return { order, scope: 'customer', row: own };
  }
  if (await isApprovedManufacturer(ctx.admin, ctx.userId)) {
    let fid = fulfillmentId;
    if (!fid) {
      const { data } = await ctx.admin.from('new_manufacturer_order_fulfillments').select('id')
        .eq('order_id', orderId).eq('manufacturer_id', ctx.userId).eq('visible_to_manufacturer', true).maybeSingle();
      fid = data?.id;
    }
    if (fid) {
      const [order] = await loadManufacturerOrders(ctx, fid);
      if (order && order.id === orderId) return { order, scope: 'manufacturer' };
    }
  }
  if (await isAdmin(ctx)) {
    const { data: row } = await ctx.admin.from('customer_orders').select('*').eq('id', orderId).maybeSingle();
    if (row) {
      const [order] = await loadFullOrders(ctx.admin, [row]);
      return { order, scope: 'admin', row };
    }
  }
  throw new HttpError(404, 'Order not found.');
}

async function buildInvoice(ctx: Ctx, order: ManagedCustomerOrder, scope: string) {
  const fulfillmentIds = scope === 'manufacturer' ? [order.fulfillmentId] : (order.fulfillments ?? []).map((f) => f.id);
  const { data: fuls } = await ctx.admin.from('new_manufacturer_order_fulfillments').select('id,manufacturer_id').in('id', fulfillmentIds.filter(Boolean) as string[]);
  const mfgIds = Array.from(new Set((fuls ?? []).map((f) => f.manufacturer_id).filter(Boolean)));
  const { data: mfgs } = mfgIds.length
    ? await ctx.admin.from('manufacturer_profiles').select('id,company_name,business_address,city,state,pin_code,mobile_number,business_email,gstin,fssai_number').in('id', mfgIds)
    : { data: [] as any[] };
  const single = (mfgs ?? []).length === 1 ? mfgs![0] : null;
  const manufacturer = single
    ? {
        businessName: single.company_name ?? '',
        address: [single.business_address, single.city, single.state, single.pin_code].filter(Boolean).join(', '),
        contactPhone: single.mobile_number ?? '',
        contactEmail: single.business_email ?? '',
        gstin: single.gstin ?? '',
        fssai: single.fssai_number ?? '',
      }
    : {
        businessName: (mfgs ?? []).map((m) => m.company_name).filter(Boolean).join(' · ') || 'PicklePro Marketplace',
        address: 'Fulfilled by multiple verified manufacturers',
      };
  return buildAuthoritativeInvoiceSnapshot({
    invoiceNumber: order.invoiceNumber,
    orderId: order.id,
    orderNumber: order.orderNumber,
    invoiceDate: order.createdAt,
    manufacturer,
    customer: {
      name: order.customerName,
      phone: order.customerPhone,
      email: scope === 'manufacturer' ? '' : order.customerEmail,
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
    transactionRef: scope === 'manufacturer' ? '' : order.transactionRef,
  });
}

function emptySummary() {
  return { totalOrders: 0, newOrders: 0, confirmed: 0, preparing: 0, readyForDispatch: 0, pickedUp: 0, inProgress: 0, inTransit: 0, delivered: 0, cancelled: 0 };
}

// ---------------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------------

async function placeOrder(ctx: Ctx) {
  const b = ctx.body;
  const method = String(b.paymentMethod || 'Cash on Delivery');
  if (method !== 'Cash on Delivery') {
    throw new HttpError(400, 'Online payments are placed through Razorpay secure checkout (create-payment-order).');
  }
  const items = Array.isArray(b.items) ? b.items : [];
  const result = await callRpc(ctx.userClient, 'new_place_order', {
    p_payload: {
      items: items.map((i: any) => ({ productId: i.productId, sizeLabel: i.sizeLabel, quantity: i.quantity })),
      addressId: b.addressId ?? null,
      address: b.address ?? '',
      paymentMethod: 'Cash on Delivery',
      promoCode: b.promoCode ?? null,
      deliverySlot: b.deliverySlot ?? b.slotId ?? null,
      idempotencyKey: b.idempotencyKey ?? null,
    },
  });
  const { order } = await loadOrderForCaller(ctx, result.orderId);
  return json(200, { ok: true, duplicate: Boolean(result.duplicate), order, orders: [order], checkoutGroupId: null });
}

async function myOrders(ctx: Ctx) {
  const { data, error } = await ctx.userClient.from('customer_orders').select('*').eq('user_id', ctx.userId)
    .order('created_at', { ascending: false }).limit(200);
  if (error) throw new HttpError(500, 'Unable to load your orders.');
  return json(200, { ok: true, orders: await loadFullOrders(ctx.userClient, data ?? []) });
}

async function getOrder(ctx: Ctx) {
  const { order, scope, row } = await loadOrderForCaller(ctx, String(ctx.body.orderId ?? ''), ctx.body.fulfillmentId);
  let invoice;
  if (scope !== 'manufacturer') {
    const { data: inv } = await ctx.admin.from('new_order_invoices').select('*').eq('order_id', order.id).maybeSingle();
    invoice = inv?.invoice_snapshot ? buildFallbackInvoice(order, inv) : await buildInvoice(ctx, order, scope);
  } else {
    invoice = await buildInvoice(ctx, order, scope);
  }
  // Refund + payment history for the owner/admin (never for manufacturers).
  let payments: any[] = [];
  let refunds: any[] = [];
  if (scope !== 'manufacturer' && row) {
    const client = scope === 'customer' ? ctx.userClient : ctx.admin;
    const [p, r] = await Promise.all([
      client.from('new_payments').select('id,provider,status,amount_paise,refunded_paise,method,razorpay_payment_id,captured_at,created_at').eq('order_id', order.id),
      client.from('new_refunds').select('id,amount_paise,status,reason,razorpay_refund_id,created_at,processed_at').eq('order_id', order.id),
    ]);
    payments = p.data ?? [];
    refunds = r.data ?? [];
  }
  return json(200, { ok: true, order, invoice, payments, refunds });
}

async function cancelOrder(ctx: Ctx) {
  const orderId = String(ctx.body.orderId ?? '');
  const reason = String(ctx.body.reason ?? ctx.body.cancellationReason ?? '').trim() || 'Cancelled by customer from My Orders';
  const result = await callRpc(ctx.userClient, 'new_customer_cancel_order', { p_order_id: orderId, p_reason: reason });
  let refund = null;
  if (result.refundId) refund = await processRefund(ctx.admin, String(result.refundId));
  const { order } = await loadOrderForCaller(ctx, orderId);
  return json(200, { ok: true, order, refund });
}

async function manufacturerOrders(ctx: Ctx) {
  await requireManufacturer(ctx);
  const all = await loadManufacturerOrders(ctx);
  const b = ctx.body;
  const filtered = filterManufacturerCustomerOrders(all, {
    status: b.status,
    pickleFilter: b.pickle,
    customerFilter: b.customer,
    searchQuery: b.searchQuery,
    sortBy: b.sortBy,
  });
  const pickles = new Map<string, { productId: string; name: string; orderCount: number }>();
  const customers = new Map<string, { customerId: string; name: string; phone: string; orderCount: number }>();
  for (const o of all) {
    const ck = o.customerId || o.customerName;
    const c = customers.get(ck) ?? { customerId: o.customerId, name: o.customerName, phone: o.customerPhone, orderCount: 0 };
    c.orderCount += 1;
    customers.set(ck, c);
    const seen = new Set<string>();
    for (const it of o.items) {
      const k = it.productId || it.name;
      if (seen.has(k)) continue;
      seen.add(k);
      const p = pickles.get(k) ?? { productId: it.productId, name: it.name, orderCount: 0 };
      p.orderCount += 1;
      pickles.set(k, p);
    }
  }
  const count = (pred: (s: string) => boolean) => all.filter((o) => pred(normalizeOrderStatus(o.status))).length;
  const summary = emptySummary();
  summary.totalOrders = all.length;
  summary.newOrders = count((s) => s === 'NEW_ORDER');
  summary.confirmed = count((s) => s === 'CONFIRMED');
  summary.preparing = count((s) => s === 'PREPARING');
  summary.readyForDispatch = count((s) => s === 'READY_FOR_DISPATCH');
  summary.pickedUp = count((s) => s === 'PICKED_UP');
  summary.inProgress = summary.confirmed + summary.preparing + summary.readyForDispatch;
  summary.inTransit = count((s) => ['IN_TRANSIT', 'DISPATCHED', 'OUT_FOR_DELIVERY'].includes(s));
  summary.delivered = count((s) => s === 'DELIVERED');
  summary.cancelled = count((s) => ['CANCELLED', 'REJECTED'].includes(s));
  return json(200, {
    ok: true,
    orders: filtered,
    pickleOptions: Array.from(pickles.values()).sort((a, b2) => b2.orderCount - a.orderCount),
    customerOptions: Array.from(customers.values()).sort((a, b2) => b2.orderCount - a.orderCount),
    summary,
    pendingResolutionCount: 0,
  });
}

async function resolveOwnFulfillment(ctx: Ctx, orderId: string, fulfillmentId?: string): Promise<string> {
  if (fulfillmentId) return fulfillmentId;
  const { data } = await ctx.admin.from('new_manufacturer_order_fulfillments').select('id,manufacturer_id')
    .eq('order_id', orderId);
  const mine = (data ?? []).filter((f) => f.manufacturer_id === ctx.userId);
  if (mine.length === 1) return mine[0].id;
  if ((data ?? []).length === 1 && (await isAdmin(ctx))) return data![0].id;
  throw new HttpError(404, 'Order allocation not found.');
}

async function updateStatus(ctx: Ctx) {
  const b = ctx.body;
  const orderId = String(b.orderId ?? '');
  const fid = await resolveOwnFulfillment(ctx, orderId, b.fulfillmentId);
  if (Array.isArray(b.batchAssignments) && b.batchAssignments.length > 0) {
    await callRpc(ctx.userClient, 'new_assign_order_batches', { p_fulfillment_id: fid, p_assignments: b.batchAssignments });
  }
  const result = await callRpc(ctx.userClient, 'new_update_fulfillment_status', {
    p_fulfillment_id: fid,
    p_to_status: String(b.status ?? ''),
    p_payload: {
      rejectionReason: b.rejectionReason ?? b.reason ?? null,
      reason: b.reason ?? null,
      courierPartner: b.courierPartner ?? null,
      trackingId: b.trackingId ?? null,
      dispatchNotes: b.dispatchNotes ?? null,
      deliveryConfirmationSource: b.deliveryConfirmationSource ?? null,
      deliveryProofNote: b.deliveryProofNote ?? null,
    },
  });
  let refund = null;
  if (result.refundId) refund = await processRefund(ctx.admin, String(result.refundId));
  const { order } = await loadOrderForCaller(ctx, orderId, fid);
  return json(200, { ok: true, order, refund });
}

async function assignBatches(ctx: Ctx) {
  const b = ctx.body;
  const orderId = String(b.orderId ?? '');
  const fid = await resolveOwnFulfillment(ctx, orderId, b.fulfillmentId);
  await callRpc(ctx.userClient, 'new_assign_order_batches', { p_fulfillment_id: fid, p_assignments: b.batchAssignments ?? [] });
  const { order } = await loadOrderForCaller(ctx, orderId, fid);
  return json(200, { ok: true, order });
}

async function manufacturerBatches(ctx: Ctx) {
  await requireManufacturer(ctx);
  // No production/preservation batch tables exist in this Supabase project yet: return an honest empty list.
  // Manufacturers can still type a batch number when assigning (validated server-side).
  return json(200, { ok: true, batches: [] });
}

async function adminUnmappedOrders(ctx: Ctx) {
  await requireAdmin(ctx);
  const { data: fuls } = await ctx.admin.from('new_manufacturer_order_fulfillments').select('*')
    .or('manufacturer_id.is.null,routing_status.eq.PENDING_ADMIN_RESOLUTION').order('created_at', { ascending: false });
  const orderIds = Array.from(new Set((fuls ?? []).map((f) => String(f.order_id))));
  const [orders, items, mfgs] = await Promise.all([
    orderIds.length ? ctx.admin.from('customer_orders').select('id,payment_method,payment_status').in('id', orderIds) : Promise.resolve({ data: [] as any[] }),
    orderIds.length ? ctx.admin.from('order_items').select('*').in('order_id', orderIds) : Promise.resolve({ data: [] as any[] }),
    ctx.admin.from('manufacturer_profiles').select('id,company_name,business_address,mobile_number,business_email').eq('status', 'APPROVED'),
  ]);
  const oById = new Map((orders.data ?? []).map((o: any) => [String(o.id), o]));
  const itemsByF = groupBy(items.data, 'fulfillment_id');
  return json(200, {
    ok: true,
    pendingFulfillments: (fuls ?? []).map((f) => ({
      fulfillmentId: f.id,
      orderId: f.order_id,
      orderNumber: f.order_number,
      customerName: f.customer_name,
      customerPhone: f.customer_phone,
      paymentMethod: oById.get(String(f.order_id))?.payment_method ?? '',
      paymentStatus: oById.get(String(f.order_id))?.payment_status ?? '',
      status: normalizeOrderStatus(f.fulfillment_status),
      routingStatus: f.routing_status,
      subtotal: f.subtotal,
      total: f.total,
      createdAt: f.created_at,
      items: (itemsByF.get(String(f.id)) ?? []).map((i) => ({
        productId: i.product_id, name: i.product_name, maker: i.maker, sizeLabel: i.size_label, weightGrams: i.weight_grams,
        unitPrice: i.unit_price, quantity: i.quantity, lineTotal: i.item_subtotal, image: i.image,
      })),
    })),
    approvedManufacturers: (mfgs.data ?? []).map((m: any) => ({
      userId: m.id, profileId: m.id, businessName: m.company_name ?? '', address: m.business_address ?? '',
      contactPhone: m.mobile_number ?? '', contactEmail: m.business_email ?? '',
    })),
  });
}

async function adminAssignFulfillmentManufacturer(ctx: Ctx) {
  await requireAdmin(ctx);
  const b = ctx.body;
  const fid = String(b.fulfillmentId ?? '');
  const mfgId = String(b.manufacturerId ?? '');
  if (!(await isApprovedManufacturer(ctx.admin, mfgId))) throw new HttpError(400, 'Choose an approved manufacturer.');
  const { data: f } = await ctx.admin.from('new_manufacturer_order_fulfillments').select('*').eq('id', fid).maybeSingle();
  if (!f) throw new HttpError(404, 'Order allocation not found.');
  if (f.manufacturer_id) {
    // Re-routing an allocation that already reserved another manufacturer's stock is not supported safely here.
    throw new HttpError(409, 'This allocation is already routed to a manufacturer.');
  }
  const { data: mp } = await ctx.admin.from('manufacturer_profiles').select('company_name').eq('id', mfgId).maybeSingle();
  await ctx.admin.from('new_manufacturer_order_fulfillments').update({
    manufacturer_id: mfgId, manufacturer_profile_id: mfgId, manufacturer_name: mp?.company_name ?? 'Manufacturer',
    routing_status: 'REASSIGNED', updated_at: new Date().toISOString(),
  }).eq('id', fid).is('manufacturer_id', null);
  await ctx.admin.from('order_items').update({ manufacturer_id: mfgId, manufacturer_profile_id: mfgId, routing_status: 'REASSIGNED' }).eq('fulfillment_id', fid);
  await ctx.admin.from('new_order_status_history').insert({
    order_id: f.order_id, fulfillment_id: fid, from_status: f.fulfillment_status, to_status: f.fulfillment_status,
    actor_role: 'admin', actor_user_id: ctx.userId, notes: b.notes ? `Routed to manufacturer: ${b.notes}` : 'Routed to manufacturer by admin',
  });
  if (b.saveProductMapping) {
    const { data: items } = await ctx.admin.from('order_items').select('product_id').eq('fulfillment_id', fid);
    for (const pid of new Set((items ?? []).map((i) => i.product_id).filter(Boolean))) {
      await callRpc(ctx.userClient, 'new_admin_set_product_manufacturer', { p_product_id: pid, p_manufacturer_id: mfgId, p_notes: b.notes ?? null });
    }
  }
  return json(200, { ok: true, fulfillmentId: fid, manufacturerId: mfgId });
}

async function upsertProductMapping(ctx: Ctx) {
  await requireAdmin(ctx);
  const b = ctx.body;
  const result = await callRpc(ctx.userClient, 'new_admin_set_product_manufacturer', {
    p_product_id: String(b.productId ?? ''), p_manufacturer_id: b.manufacturerId || null, p_notes: b.notes ?? null,
  });
  return json(200, { ok: true, ...result });
}

async function getInvoice(ctx: Ctx) {
  const { order, scope } = await loadOrderForCaller(ctx, String(ctx.body.orderId ?? ''), ctx.body.fulfillmentId);
  let invoice;
  if (scope !== 'manufacturer') {
    const { data: inv } = await ctx.admin.from('new_order_invoices').select('*').eq('order_id', order.id).maybeSingle();
    invoice = inv?.invoice_snapshot ? buildFallbackInvoice(order, inv) : await buildInvoice(ctx, order, scope);
  } else {
    invoice = await buildInvoice(ctx, order, scope);
  }
  return json(200, { ok: true, invoice, order });
}

function pdfSafe(text: unknown): string {
  // Standard PDF fonts are WinAnsi only: replace the rupee sign and drop other unsupported characters.
  return String(text ?? '').replace(/₹/g, 'Rs. ').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');
}

async function invoicePdf(ctx: Ctx) {
  const { order, scope } = await loadOrderForCaller(ctx, String(ctx.body.orderId ?? ''), ctx.body.fulfillmentId);
  const inv = await buildInvoice(ctx, order, scope);
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let y = 800;
  const line = (text: string, opts: { size?: number; b?: boolean; x?: number } = {}) => {
    page.drawText(pdfSafe(text), { x: opts.x ?? 40, y, size: opts.size ?? 10, font: opts.b ? bold : font, color: rgb(0.1, 0.1, 0.1) });
  };
  line('PicklePro · Tax Invoice', { size: 18, b: true }); y -= 24;
  line(`Invoice ${inv.invoiceNumber}   ·   Order ${inv.orderNumber}   ·   ${String(inv.invoiceDate).slice(0, 10)}`); y -= 24;
  line('Sold by', { b: true }); y -= 14;
  line(inv.manufacturer.businessName); y -= 12;
  if (inv.manufacturer.address) { line(inv.manufacturer.address); y -= 12; }
  if (inv.manufacturer.gstin) { line(`GSTIN ${inv.manufacturer.gstin}`); y -= 12; }
  if (inv.manufacturer.fssai) { line(`FSSAI ${inv.manufacturer.fssai}`); y -= 12; }
  y -= 10;
  line('Bill / Ship to', { b: true }); y -= 14;
  line(inv.customer.name); y -= 12;
  if (inv.customer.phone) { line(inv.customer.phone); y -= 12; }
  line(inv.customer.deliveryAddress.slice(0, 110)); y -= 22;
  line('Item', { b: true }); line('Size', { b: true, x: 300 }); line('Qty', { b: true, x: 370 }); line('Rate', { b: true, x: 420 }); line('Amount', { b: true, x: 490 }); y -= 16;
  for (const it of inv.items) {
    if (y < 140) break;
    line(String(it.productName).slice(0, 48)); line(it.sizeLabel, { x: 300 }); line(String(it.quantity), { x: 370 });
    line(`Rs. ${it.unitPrice}`, { x: 420 }); line(`Rs. ${it.lineTotal}`, { x: 490 }); y -= 14;
  }
  y -= 10;
  const total = (label: string, value: number, b = false) => { line(label, { x: 380, b }); line(`Rs. ${value}`, { x: 490, b }); y -= 14; };
  total('Subtotal', inv.subtotal);
  if (inv.discountAmount) total('Discount', -inv.discountAmount);
  total(inv.taxLabel, inv.taxAmount);
  total('Delivery', inv.deliveryCharge);
  total('Grand total', inv.grandTotal, true);
  y -= 10;
  line(`Payment: ${inv.paymentMethod} · ${inv.paymentStatus}${inv.transactionRef ? ` · Ref ${inv.transactionRef}` : ''}`);
  const bytes = await pdf.save();
  return new Response(new Blob([bytes as BlobPart], { type: "application/pdf" }), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="PicklePro-Invoice-${pdfSafe(inv.invoiceNumber).replace(/[^A-Za-z0-9-_]/g, '')}.pdf"`,
    },
  });
}

async function notificationsInbox(ctx: Ctx) {
  let q = ctx.userClient.from('notifications').select('*').eq('user_id', ctx.userId).order('created_at', { ascending: false }).limit(100);
  if (ctx.body.role) q = q.eq('role', String(ctx.body.role));
  const { data, error } = await q;
  if (error) throw new HttpError(500, 'Unable to load notifications.');
  return json(200, {
    ok: true,
    notifications: (data ?? []).map((n) => ({
      id: String(n.id),
      role: n.role === 'manufacturer' || n.role === 'supplier' ? n.role : 'customer',
      icon: n.icon || 'notifications-outline',
      title: n.title || 'Notification',
      body: n.body || '',
      time: n.time_label || new Date(n.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
      targetRoute: n.target_route ?? undefined,
      unread: n.unread !== false,
      createdAt: n.created_at,
      notificationType: n.notification_type ?? undefined,
      orderId: n.order_id ?? null,
      eventKey: n.event_key ?? null,
    })),
  });
}

async function notificationRead(ctx: Ctx) {
  const id = String(ctx.body.notificationId ?? '');
  if (!id) throw new HttpError(400, 'notificationId is required.');
  await ctx.admin.from('notifications').update({ unread: false }).eq('id', id).eq('user_id', ctx.userId);
  return json(200, { ok: true });
}

async function adminRetryRefunds(ctx: Ctx) {
  await requireAdmin(ctx);
  const orderId = String(ctx.body.orderId ?? '');
  // Failed refunds are re-queued explicitly by an admin; processRefund re-checks the provider for an existing refund first.
  await ctx.admin.from('new_refunds').update({ status: 'PENDING', updated_at: new Date().toISOString() }).eq('order_id', orderId).eq('status', 'FAILED');
  return json(200, { ok: true, results: await processPendingRefundsForOrder(ctx.admin, orderId) });
}

const ACTIONS: Record<string, (ctx: Ctx) => Promise<Response>> = {
  place: placeOrder,
  my_orders: myOrders,
  get_order: getOrder,
  cancel: cancelOrder,
  manufacturer_orders: manufacturerOrders,
  manufacturer_batches: manufacturerBatches,
  assign_batches: assignBatches,
  update_status: updateStatus,
  admin_unmapped_orders: adminUnmappedOrders,
  admin_assign_fulfillment_manufacturer: adminAssignFulfillmentManufacturer,
  upsert_product_mapping: upsertProductMapping,
  get_invoice: getInvoice,
  invoice_pdf: invoicePdf,
  notifications_inbox: notificationsInbox,
  notification_read: notificationRead,
  admin_retry_refunds: adminRetryRefunds,
};

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    if (req.method !== 'POST' && req.method !== 'GET') throw new HttpError(405, 'Method not allowed.');
    const body = await readBody(req);
    const handler = ACTIONS[String(body.action ?? '')];
    if (!handler) throw new HttpError(400, 'Unknown action.');
    const { user, userClient } = await requireUser(req);
    return await handler({ req, body, userId: user.id, userClient, admin: getAdminClient() });
  } catch (err) {
    return handleError(err);
  }
});
