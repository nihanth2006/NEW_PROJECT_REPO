import { Platform } from 'react-native';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import {
  fetchSupabaseEdgeBinary,
  invokeSupabaseEdgeFunction,
  isEdgeFunctionUnavailable,
} from './newSupabaseEdgeClient';
import {
  buildAuthoritativeInvoiceSnapshot,
  buildOrderTrackingTimeline,
  calculateAuthoritativeOrderTotals,
  filterManufacturerCustomerOrders,
  formatWeightFromGrams,
  generateInvoiceNumber,
  generateOrderNumber,
  getOrderStatusLabel,
  normalizeOrderStatus,
  parseSizeWeightGrams,
  validateOrderStatusTransition,
  type AuthoritativeInvoiceSnapshot,
  type CanonicalOrderStatus,
  type DeliveryConfirmationSource,
  type ManagedCustomerOrder,
  type OrderBatchAllocationSummary,
  type OrderFulfillmentSegment,
  type OrderItemSnapshot,
  type OrderStatusHistoryEntry,
  type RoutingStatus,
} from './newCustomerOrderRules';
import { buildFallbackInvoice, mapRawOrderRowToManaged } from './newCustomerOrderMapper';

export interface PlaceCustomerOrderPayload {
  items: Array<{
    productId: string;
    name: string;
    maker?: string;
    sizeLabel: string;
    unitPrice: number;
    quantity: number;
    image?: string;
  }>;
  address: string;
  /** Saved address id (customer_addresses.id); the backend snapshots it from the caller's own record. */
  addressId?: string;
  /** Delivery window chosen at checkout; the backend books the next free slot transactionally. */
  deliverySlot?: 'morning' | 'evening';
  paymentMethod?: string;
  promoCode?: string;
  deliveryCharge?: number;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  idempotencyKey?: string;
}

export interface ManufacturerBatchOption {
  id: string;
  batchNumber: string;
  productId: string | null;
  productName: string;
  sourceTable: string;
  availableQtyKg: number;
  status: string;
  preservationDate?: string;
  expiryDate?: string;
}

export interface OrderBatchAssignmentInput {
  productId: string;
  sizeLabel?: string;
  batchId?: string | null;
  batchNumber: string;
  preservationRecordId?: string | null;
}

export interface ManufacturerOrderListResponse {
  ok: boolean;
  orders: ManagedCustomerOrder[];
  pickleOptions: Array<{ productId: string; name: string; orderCount: number }>;
  customerOptions: Array<{ customerId: string; name: string; phone: string; orderCount: number }>;
  summary: {
    totalOrders: number;
    newOrders: number;
    confirmed: number;
    preparing: number;
    readyForDispatch: number;
    pickedUp: number;
    inProgress: number;
    inTransit: number;
    delivered: number;
    cancelled: number;
  };
  pendingResolutionCount?: number;
  error?: string;
}

export interface ApprovedManufacturerOption {
  userId: string;
  profileId?: string | null;
  businessName: string;
  address?: string;
  contactPhone?: string;
  contactEmail?: string;
}

export interface AdminUnmappedFulfillmentRow {
  fulfillmentId: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  paymentMethod: string;
  paymentStatus: string;
  status: CanonicalOrderStatus;
  routingStatus: RoutingStatus;
  subtotal: number;
  total: number;
  createdAt: string;
  items: OrderItemSnapshot[];
}

export interface PersistedNotificationItem {
  id: string;
  role: 'customer' | 'supplier' | 'manufacturer';
  icon: string;
  title: string;
  body: string;
  time: string;
  targetRoute?: string;
  unread: boolean;
  createdAt?: string;
  notificationType?: string;
  orderId?: string | null;
  eventKey?: string | null;
}

async function getCurrentAuthUserId(): Promise<string | null> {
  if (!supabase || !isSupabaseConfigured()) return null;
  try {
    const { data } = await supabase.auth.getUser();
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}

export async function placeCustomerOrderApi(payload: PlaceCustomerOrderPayload): Promise<{
  ok: true;
  order: ManagedCustomerOrder;
  orders: ManagedCustomerOrder[];
  checkoutGroupId?: string | null;
}> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    order: ManagedCustomerOrder;
    orders: ManagedCustomerOrder[];
    checkoutGroupId?: string | null;
  }>('new-customer-orders', {
    action: 'place',
    ...(payload as unknown as Record<string, any>),
  });

  if (edgeRes.ok && edgeRes.data) {
    return edgeRes.data;
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const userId = await getCurrentAuthUserId();
    if (!userId) {
      throw new Error('Please sign in to your customer account to place an order.');
    }

    // Recompute authoritative prices from live customer_products catalog
    const productIds = Array.from(new Set(payload.items.map((i) => i.productId).filter(Boolean)));
    const { data: catalogRows } = await supabase
      .from('customer_products')
      .select('id, name, maker, weight_label, price, image, is_available, manual_out_of_stock')
      .in('id', productIds);

    const catMap = new Map<string, any>();
    for (const c of catalogRows ?? []) catMap.set(String(c.id), c);

    const verifiedItems = payload.items.map((item) => {
      const cat = catMap.get(item.productId);
      if (cat && (cat.is_available === false || cat.manual_out_of_stock)) {
        throw new Error(`${cat.name || item.name} is currently Out of Stock.`);
      }
      let unitPrice = Math.round(Number(item.unitPrice));
      if (cat && Number(cat.price) > 0) {
        const baseGrams = parseSizeWeightGrams(cat.weight_label || '500 g');
        const reqGrams = parseSizeWeightGrams(item.sizeLabel);
        unitPrice =
          baseGrams > 0 && reqGrams > 0 && reqGrams !== baseGrams
            ? Math.max(1, Math.round((Number(cat.price) * reqGrams) / baseGrams))
            : Math.round(Number(cat.price));
      }
      return {
        productId: item.productId,
        name: String(cat?.name || item.name),
        maker: String(cat?.maker || item.maker || 'MA INTI PACHALLU'),
        sizeLabel: item.sizeLabel || String(cat?.weight_label || '500 g'),
        unitPrice,
        quantity: item.quantity,
        image: String(item.image || cat?.image || ''),
      };
    });

    const totals = calculateAuthoritativeOrderTotals({
      items: verifiedItems,
      promoCode: payload.promoCode,
      deliveryCharge: payload.deliveryCharge ?? 0,
      taxRate: 0.085,
    });

    const nowIso = new Date().toISOString();
    const orderNumber = generateOrderNumber();
    const orderId = `PP-C-${Math.floor(290000 + Math.random() * 900000)}`;
    const expectedDate = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const invoiceNumber = generateInvoiceNumber(orderNumber);
    const timeline = buildOrderTrackingTimeline({ status: 'NEW_ORDER', createdAt: nowIso });

    const { data: inserted, error } = await supabase
      .from('customer_orders')
      .insert({
        id: orderId,
        user_id: userId,
        date_label: nowIso.slice(0, 10),
        status: 'NEW_ORDER',
        payment_status: 'PENDING',
        expected_date: expectedDate,
        items: totals.items,
        subtotal: totals.subtotal,
        discount: totals.discount,
        tax: totals.tax,
        total: totals.total,
        address: payload.address,
        payment_method: payload.paymentMethod || 'Cash on Delivery',
        timeline,
        order_number: orderNumber,
        invoice_number: invoiceNumber,
        customer_name: payload.customerName || 'Customer',
        customer_phone: payload.customerPhone || '',
        customer_email: payload.customerEmail || '',
      })
      .select('*')
      .single();

    if (error || !inserted) {
      // Phase 4B revokes direct client INSERT on customer_orders for payment tamper protection;
      // surface a clear actionable message guiding deployment of new-customer-orders or Razorpay checkout.
      throw new Error(
        error?.message?.toLowerCase().includes('permission denied')
          ? 'Cash on Delivery order placement requires the `new-customer-orders` Supabase Edge Function to be deployed, or use Razorpay Secure Payment which is live now.'
          : error?.message || 'Unable to place customer order.'
      );
    }

    const mapped = mapRawOrderRowToManaged(inserted);
    return { ok: true, order: mapped, orders: [mapped], checkoutGroupId: null };
  }

  throw new Error(edgeRes.error || 'Customer order request failed.');
}

export async function fetchCustomerMyOrders(): Promise<ManagedCustomerOrder[]> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    orders: ManagedCustomerOrder[];
  }>('new-customer-orders', { action: 'my_orders' });

  if (edgeRes.ok && Array.isArray(edgeRes.data?.orders)) {
    return edgeRes.data.orders;
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const userId = await getCurrentAuthUserId();
    if (!userId) return [];
    const { data, error } = await supabase
      .from('customer_orders')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) {
      throw new Error(error.message || 'Unable to load your orders.');
    }
    const rows = data ?? [];
    const orderIds = rows.map((r: any) => String(r.id)).filter(Boolean);
    const itemsByOrder = new Map<string, any[]>();
    const allocsByOrder = new Map<string, any[]>();
    const histByOrder = new Map<string, any[]>();
    const fulfillmentsByOrder = new Map<string, any[]>();

    if (orderIds.length > 0) {
      const [oiRes, allocRes, histRes, fulRes] = await Promise.all([
        supabase.from('order_items').select('*').in('order_id', orderIds),
        supabase.from('new_batch_allocations').select('*').in('order_id', orderIds),
        supabase
          .from('new_order_status_history')
          .select('*')
          .in('order_id', orderIds)
          .order('created_at', { ascending: true }),
        supabase
          .from('new_manufacturer_order_fulfillments')
          .select('*')
          .in('order_id', orderIds),
      ]);
      for (const r of oiRes.data ?? []) {
        const oid = String(r.order_id);
        itemsByOrder.set(oid, [...(itemsByOrder.get(oid) ?? []), r]);
      }
      for (const r of allocRes.data ?? []) {
        const oid = String(r.order_id);
        allocsByOrder.set(oid, [...(allocsByOrder.get(oid) ?? []), r]);
      }
      for (const r of histRes.data ?? []) {
        const oid = String(r.order_id);
        histByOrder.set(oid, [...(histByOrder.get(oid) ?? []), r]);
      }
      for (const r of fulRes.data ?? []) {
        const oid = String(r.order_id);
        fulfillmentsByOrder.set(oid, [...(fulfillmentsByOrder.get(oid) ?? []), r]);
      }
    }

    return rows.map((r: any) =>
      mapRawOrderRowToManaged(r, {
        orderItems: itemsByOrder.get(String(r.id)),
        allocations: allocsByOrder.get(String(r.id)),
        history: histByOrder.get(String(r.id)),
        fulfillments: fulfillmentsByOrder.get(String(r.id)),
      })
    );
  }

  throw new Error(edgeRes.error || 'Unable to load your orders.');
}

export async function fetchCustomerOrderById(
  orderId: string,
  fulfillmentId?: string
): Promise<{
  order: ManagedCustomerOrder;
  invoice: AuthoritativeInvoiceSnapshot;
}> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    order: ManagedCustomerOrder;
    invoice: AuthoritativeInvoiceSnapshot;
  }>('new-customer-orders', {
    action: 'get_order',
    orderId,
    ...(fulfillmentId ? { fulfillmentId } : {}),
  });

  if (edgeRes.ok && edgeRes.data?.order) {
    return { order: edgeRes.data.order, invoice: edgeRes.data.invoice };
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const [{ data: row, error }, { data: invRow }, oiRes, allocRes, histRes, fulRes] = await Promise.all([
      supabase.from('customer_orders').select('*').eq('id', orderId).maybeSingle(),
      supabase.from('new_order_invoices').select('*').eq('order_id', orderId).maybeSingle(),
      supabase.from('order_items').select('*').eq('order_id', orderId),
      supabase.from('new_batch_allocations').select('*').eq('order_id', orderId),
      supabase
        .from('new_order_status_history')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: true }),
      supabase.from('new_manufacturer_order_fulfillments').select('*').eq('order_id', orderId),
    ]);
    if (error || !row) {
      throw new Error(error?.message || 'Order not found.');
    }
    const order = mapRawOrderRowToManaged(row, {
      orderItems: oiRes.data ?? undefined,
      allocations: allocRes.data ?? undefined,
      history: histRes.data ?? undefined,
      fulfillments: fulRes.data ?? undefined,
    });
    const invoice = buildFallbackInvoice(order, invRow);
    return { order, invoice };
  }

  throw new Error(edgeRes.error || 'Unable to load order details.');
}

export async function cancelCustomerOrderApi(orderId: string): Promise<ManagedCustomerOrder> {
  const edgeRes = await invokeSupabaseEdgeFunction<{ ok: true; order: ManagedCustomerOrder }>(
    'new-customer-orders',
    { action: 'cancel', orderId }
  );

  if (edgeRes.ok && edgeRes.data?.order) {
    return edgeRes.data.order;
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const userId = await getCurrentAuthUserId();
    if (!userId) throw new Error('Please sign in to cancel an order.');

    const { data: existing, error: fetchErr } = await supabase
      .from('customer_orders')
      .select('*')
      .eq('id', orderId)
      .eq('user_id', userId)
      .maybeSingle();
    if (fetchErr || !existing) throw new Error(fetchErr?.message || 'Order not found.');

    const check = validateOrderStatusTransition({
      fromStatus: normalizeOrderStatus(existing.status),
      toStatus: 'CANCELLED',
      actorRole: 'customer',
    });
    if (!check.allowed) {
      throw new Error(check.error || 'Order cannot be cancelled at this stage.');
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await supabase
      .from('customer_orders')
      .update({ status: 'CANCELLED', cancelled_at: nowIso })
      .eq('id', orderId)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new Error(
        updErr?.message?.toLowerCase().includes('permission denied')
          ? 'Order cancellation requires the `new-customer-orders` Supabase Edge Function to be deployed.'
          : updErr?.message || 'Unable to cancel order.'
      );
    }
    return mapRawOrderRowToManaged(updated);
  }

  throw new Error(edgeRes.error || 'Unable to cancel order.');
}

export async function fetchManufacturerCustomerOrders(filters?: {
  status?: 'ALL' | CanonicalOrderStatus;
  pickle?: string;
  customer?: string;
  searchQuery?: string;
  sortBy?: 'latest' | 'oldest' | 'order_id' | 'status' | 'pickle' | 'customer';
}): Promise<ManufacturerOrderListResponse> {
  const edgeRes = await invokeSupabaseEdgeFunction<ManufacturerOrderListResponse>(
    'new-customer-orders',
    {
      action: 'manufacturer_orders',
      status: filters?.status && filters.status !== 'ALL' ? filters.status : undefined,
      pickle: filters?.pickle?.trim() || undefined,
      customer: filters?.customer?.trim() || undefined,
      searchQuery: filters?.searchQuery?.trim() || undefined,
      sortBy: filters?.sortBy || undefined,
    }
  );

  if (edgeRes.ok && edgeRes.data) {
    return edgeRes.data;
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const userId = await getCurrentAuthUserId();
    if (!userId) {
      return {
        ok: false,
        orders: [],
        pickleOptions: [],
        customerOptions: [],
        summary: {
          totalOrders: 0,
          newOrders: 0,
          confirmed: 0,
          preparing: 0,
          readyForDispatch: 0,
          pickedUp: 0,
          inProgress: 0,
          inTransit: 0,
          delivered: 0,
          cancelled: 0,
        },
        error: 'Please sign in as an approved Manufacturer.',
      };
    }

    const [{ data, error }, { data: itemRows }, fulRes] = await Promise.all([
      supabase.from('customer_orders').select('*').order('created_at', { ascending: false }),
      supabase.from('order_items').select('*').eq('manufacturer_id', userId),
      supabase.from('new_manufacturer_order_fulfillments').select('*').eq('manufacturer_id', userId),
    ]);

    if (error) {
      throw new Error(error.message || 'Unable to load customer orders.');
    }

    const orderItemsByOrder = new Map<string, any[]>();
    for (const oi of itemRows ?? []) {
      const oid = String(oi.order_id);
      orderItemsByOrder.set(oid, [...(orderItemsByOrder.get(oid) ?? []), oi]);
    }

    const ownFulfillmentByOrder = new Map<string, any>();
    for (const f of fulRes.data ?? []) {
      ownFulfillmentByOrder.set(String(f.order_id), f);
    }

    const orderIds = (data ?? []).map((r: any) => String(r.id)).filter(Boolean);
    const allocsByOrder = new Map<string, any[]>();
    const histByOrder = new Map<string, any[]>();
    if (orderIds.length > 0) {
      const [allocRes, histRes] = await Promise.all([
        supabase
          .from('new_batch_allocations')
          .select('*')
          .in('order_id', orderIds)
          .eq('manufacturer_id', userId),
        supabase
          .from('new_order_status_history')
          .select('*')
          .in('order_id', orderIds)
          .order('created_at', { ascending: true }),
      ]);
      for (const a of allocRes.data ?? []) {
        const oid = String(a.order_id);
        allocsByOrder.set(oid, [...(allocsByOrder.get(oid) ?? []), a]);
      }
      for (const h of histRes.data ?? []) {
        const oid = String(h.order_id);
        histByOrder.set(oid, [...(histByOrder.get(oid) ?? []), h]);
      }
    }

    const allOrders = (data ?? [])
      .filter((r: any) => {
        const oid = String(r.id);
        if (ownFulfillmentByOrder.has(oid)) return true;
        if (r.manufacturer_id && String(r.manufacturer_id) === userId) return true;
        if ((orderItemsByOrder.get(oid) ?? []).length > 0) return true;
        const jsonItems: any[] = Array.isArray(r.items) ? r.items : [];
        return jsonItems.some((it) => String(it.manufacturerId ?? it.manufacturer_id ?? '') === userId);
      })
      .map((r: any) => {
        const oid = String(r.id);
        const ownFul = ownFulfillmentByOrder.get(oid);
        const managed = mapRawOrderRowToManaged(r, {
          orderItems: orderItemsByOrder.get(oid),
          allocations: allocsByOrder.get(oid),
          history: histByOrder.get(oid),
          fulfillments: ownFul ? [ownFul] : undefined,
        });
        const ownItems = managed.items.filter((it) => it.manufacturerId === userId);
        const scopedItems =
          ownItems.length > 0
            ? ownItems
            : managed.manufacturerId === userId
            ? managed.items
            : [];

        if (ownFul) {
          const fulStatus = normalizeOrderStatus(ownFul.fulfillment_status);
          return {
            ...managed,
            fulfillmentId: String(ownFul.id),
            routingStatus: (ownFul.routing_status || managed.routingStatus || 'ROUTED') as RoutingStatus,
            status: fulStatus,
            statusLabel: getOrderStatusLabel(fulStatus),
            items: scopedItems,
            subtotal: Number(ownFul.subtotal ?? managed.subtotal),
            discount: Number(ownFul.discount ?? managed.discount),
            tax: Number(ownFul.tax ?? managed.tax),
            deliveryCharge: Number(ownFul.delivery_charge ?? managed.deliveryCharge),
            total: Number(ownFul.total ?? managed.total),
            courierPartner: String(ownFul.courier_partner ?? managed.courierPartner),
            trackingId: String(ownFul.tracking_id ?? managed.trackingId),
            dispatchNotes: String(ownFul.dispatch_notes ?? managed.dispatchNotes),
            expectedDate: String(ownFul.expected_delivery_date || managed.expectedDate),
          };
        }

        if (scopedItems.length > 0 && scopedItems.length < managed.items.length) {
          const sub = scopedItems.reduce((s, it) => s + it.lineTotal, 0);
          const ratio = managed.subtotal > 0 ? sub / managed.subtotal : 1;
          return {
            ...managed,
            items: scopedItems,
            subtotal: sub,
            discount: Math.round(managed.discount * ratio),
            tax: Math.round(managed.tax * ratio),
            total: Math.max(0, Math.round(managed.total * ratio)),
          };
        }
        return managed;
      });

    const filtered = filterManufacturerCustomerOrders(allOrders, {
      status: filters?.status,
      pickleFilter: filters?.pickle,
      customerFilter: filters?.customer,
      searchQuery: filters?.searchQuery,
      sortBy: filters?.sortBy,
    });

    const pickleCount = new Map<string, { productId: string; name: string; orderCount: number }>();
    const customerCount = new Map<string, { customerId: string; name: string; phone: string; orderCount: number }>();

    for (const o of allOrders) {
      const custKey = o.customerId || o.customerName;
      const existingCust = customerCount.get(custKey) ?? {
        customerId: o.customerId,
        name: o.customerName,
        phone: o.customerPhone,
        orderCount: 0,
      };
      existingCust.orderCount += 1;
      customerCount.set(custKey, existingCust);

      const seenPickles = new Set<string>();
      for (const item of o.items) {
        const key = item.productId || item.name;
        if (seenPickles.has(key)) continue;
        seenPickles.add(key);
        const existingP = pickleCount.get(key) ?? {
          productId: item.productId,
          name: item.name,
          orderCount: 0,
        };
        existingP.orderCount += 1;
        pickleCount.set(key, existingP);
      }
    }

    const newOrders = allOrders.filter((o) => o.status === 'NEW_ORDER').length;
    const confirmed = allOrders.filter((o) => o.status === 'CONFIRMED').length;
    const preparing = allOrders.filter((o) => o.status === 'PREPARING').length;
    const readyForDispatch = allOrders.filter((o) => o.status === 'READY_FOR_DISPATCH').length;
    const pickedUp = allOrders.filter((o) => o.status === 'PICKED_UP').length;
    const inTransit = allOrders.filter((o) =>
      ['IN_TRANSIT', 'DISPATCHED', 'OUT_FOR_DELIVERY'].includes(o.status)
    ).length;
    const delivered = allOrders.filter((o) => o.status === 'DELIVERED').length;
    const cancelled = allOrders.filter((o) =>
      ['CANCELLED', 'REJECTED'].includes(o.status)
    ).length;

    return {
      ok: true,
      orders: filtered,
      pickleOptions: Array.from(pickleCount.values()).sort((a, b) => b.orderCount - a.orderCount),
      customerOptions: Array.from(customerCount.values()).sort((a, b) => b.orderCount - a.orderCount),
      summary: {
        totalOrders: allOrders.length,
        newOrders,
        confirmed,
        preparing,
        readyForDispatch,
        pickedUp,
        inProgress: confirmed + preparing + readyForDispatch,
        inTransit,
        delivered,
        cancelled,
      },
      pendingResolutionCount: 0,
    };
  }

  throw new Error(edgeRes.error || 'Unable to load manufacturer orders.');
}

export async function fetchManufacturerAvailableBatchesApi(
  productId?: string
): Promise<ManufacturerBatchOption[]> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    batches: ManufacturerBatchOption[];
  }>('new-customer-orders', {
    action: 'manufacturer_batches',
    productId: productId?.trim() || undefined,
  });

  if (edgeRes.ok && Array.isArray(edgeRes.data?.batches)) {
    return edgeRes.data.batches;
  }

  if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
    const userId = await getCurrentAuthUserId();
    if (!userId) return [];

    const out: ManufacturerBatchOption[] = [];
    const seen = new Set<string>();

    const [presRes, prodRes] = await Promise.all([
      supabase
        .from('new_preservation_records')
        .select('*')
        .eq('manufacturer_id', userId)
        .order('created_at', { ascending: false })
        .limit(100),
      supabase
        .from('production_batches')
        .select('*')
        .eq('owner_id', userId)
        .order('created_at', { ascending: false })
        .limit(100),
    ]);

    for (const r of presRes.data ?? []) {
      const code = String(r.batch_code || '').trim();
      if (!code || seen.has(code)) continue;
      if (productId && r.product_id && String(r.product_id) !== productId) continue;
      seen.add(code);
      out.push({
        id: String(r.id),
        batchNumber: code,
        productId: r.product_id ?? null,
        productName: String(r.product_name || 'Pickle Batch'),
        sourceTable: 'new_preservation_records',
        availableQtyKg: Number(r.remaining_quantity_kg ?? r.initial_quantity_kg ?? 0),
        status: String(r.preservation_status || 'IN_PRESERVATION'),
        preservationDate: r.preservation_start_date ? String(r.preservation_start_date) : undefined,
        expiryDate: r.expiry_date ? String(r.expiry_date) : undefined,
      });
    }

    for (const b of prodRes.data ?? []) {
      const code = String(b.batch_code || '').trim();
      if (!code || seen.has(code)) continue;
      if (productId && b.product_id && String(b.product_id) !== productId) continue;
      seen.add(code);
      out.push({
        id: String(b.id),
        batchNumber: code,
        productId: b.product_id ?? null,
        productName: String(b.product_name || b.recipe_name || 'Production Batch'),
        sourceTable: 'production_batches',
        availableQtyKg: Number(b.total_yield_kg ?? 0),
        status: String(b.stage || 'ACTIVE'),
        preservationDate: b.started_at ? String(b.started_at) : undefined,
      });
    }

    return out;
  }

  return [];
}

export async function assignOrderBatchesApi(
  orderId: string,
  batchAssignments: OrderBatchAssignmentInput[],
  fulfillmentId?: string
): Promise<ManagedCustomerOrder> {
  const edgeRes = await invokeSupabaseEdgeFunction<{ ok: true; order: ManagedCustomerOrder }>(
    'new-customer-orders',
    {
      action: 'assign_batches',
      orderId,
      ...(fulfillmentId ? { fulfillmentId } : {}),
      batchAssignments,
    }
  );

  if (edgeRes.ok && edgeRes.data?.order) {
    return edgeRes.data.order;
  }

  throw new Error(
    edgeRes.error || 'Assigning production batches requires the `new-customer-orders` Edge Function.'
  );
}

export async function updateManufacturerOrderStatusApi(
  orderId: string,
  payload: {
    fulfillmentId?: string;
    status: CanonicalOrderStatus;
    courierPartner?: string;
    trackingId?: string;
    dispatchNotes?: string;
    deliveryConfirmationSource?: DeliveryConfirmationSource;
    deliveryProofNote?: string;
    /** Mandatory (validated in new_update_fulfillment_status) when rejecting or cancelling. */
    reason?: string;
    rejectionReason?: string;
    batchAssignments?: OrderBatchAssignmentInput[];
  }
): Promise<ManagedCustomerOrder> {
  const edgeRes = await invokeSupabaseEdgeFunction<{ ok: true; order: ManagedCustomerOrder }>(
    'new-customer-orders',
    { action: 'update_status', orderId, ...payload }
  );

  if (edgeRes.ok && edgeRes.data?.order) {
    return edgeRes.data.order;
  }

  throw new Error(
    edgeRes.error ||
      'Order fulfillment status updates require the `new-customer-orders` Supabase Edge Function.'
  );
}

export async function fetchAdminUnmappedOrdersApi(): Promise<{
  pendingFulfillments: AdminUnmappedFulfillmentRow[];
  approvedManufacturers: ApprovedManufacturerOption[];
}> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    pendingFulfillments: AdminUnmappedFulfillmentRow[];
    approvedManufacturers: ApprovedManufacturerOption[];
  }>('new-customer-orders', { action: 'admin_unmapped_orders' });

  if (edgeRes.ok && edgeRes.data) {
    return {
      pendingFulfillments: edgeRes.data.pendingFulfillments ?? [],
      approvedManufacturers: edgeRes.data.approvedManufacturers ?? [],
    };
  }

  throw new Error(edgeRes.error || 'Unable to load unmapped order resolution queue.');
}

export async function adminAssignFulfillmentManufacturerApi(payload: {
  orderId: string;
  fulfillmentId: string;
  manufacturerId: string;
  saveProductMapping?: boolean;
  notes?: string;
}): Promise<{ ok: true; fulfillmentId: string; manufacturerId: string }> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    fulfillmentId: string;
    manufacturerId: string;
  }>('new-customer-orders', {
    action: 'admin_assign_fulfillment_manufacturer',
    ...payload,
  });

  if (edgeRes.ok && edgeRes.data) {
    return edgeRes.data;
  }

  throw new Error(edgeRes.error || 'Unable to assign manufacturer to fulfillment.');
}

export async function upsertProductManufacturerMappingApi(payload: {
  productId: string;
  manufacturerId?: string;
  notes?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const edgeRes = await invokeSupabaseEdgeFunction<{ ok: true }>(
    'new-customer-orders',
    {
      action: 'upsert_product_mapping',
      ...payload,
    }
  );
  if (edgeRes.ok) return { ok: true };
  return { ok: false, error: edgeRes.error };
}

export async function fetchOrderInvoiceApi(orderId: string): Promise<{
  invoice: AuthoritativeInvoiceSnapshot;
  order: ManagedCustomerOrder;
}> {
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: true;
    invoice: AuthoritativeInvoiceSnapshot;
    order: ManagedCustomerOrder;
  }>('new-customer-orders', { action: 'get_invoice', orderId });

  if (edgeRes.ok && edgeRes.data?.invoice && edgeRes.data?.order) {
    return { invoice: edgeRes.data.invoice, order: edgeRes.data.order };
  }

  if (isEdgeFunctionUnavailable(edgeRes)) {
    return fetchCustomerOrderById(orderId);
  }

  throw new Error(edgeRes.error || 'Unable to load order invoice.');
}

/**
 * Downloads the authoritative PicklePro PDF invoice directly from the
 * `new-customer-orders` Supabase Edge Function.
 */
export async function downloadOrderInvoicePdf(
  orderId: string,
  invoiceNumber?: string
): Promise<{ ok: boolean; fileName?: string; error?: string }> {
  try {
    const res = await fetchSupabaseEdgeBinary('new-customer-orders', {
      method: 'GET',
      queryParams: {
        action: 'invoice_pdf',
        orderId,
      },
    });

    if (!res.ok || !res.response) {
      return { ok: false, error: res.error || `Unable to download PDF (${res.status}).` };
    }

    const safeFileName = `PicklePro-Invoice-${String(invoiceNumber || orderId).replace(/[^A-Za-z0-9-_]/g, '')}.pdf`;

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const blob = await res.response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = safeFileName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      setTimeout(() => {
        try {
          document.body.removeChild(anchor);
          URL.revokeObjectURL(blobUrl);
        } catch {
          // ignore cleanup errors
        }
      }, 1500);
      return { ok: true, fileName: safeFileName };
    }

    return {
      ok: true,
      fileName: safeFileName,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Unable to download PDF invoice.' };
  }
}

export async function fetchNotificationInbox(
  role?: 'customer' | 'manufacturer' | 'supplier'
): Promise<PersistedNotificationItem[]> {
  try {
    const edgeRes = await invokeSupabaseEdgeFunction<{
      ok: true;
      notifications: PersistedNotificationItem[];
    }>('new-customer-orders', { action: 'notifications_inbox', role });
    if (edgeRes.ok && Array.isArray(edgeRes.data?.notifications)) {
      return edgeRes.data.notifications;
    }

    if (isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
      const userId = await getCurrentAuthUserId();
      if (!userId) return [];
      let query = supabase
        .from('notifications')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (role) {
        query = query.eq('role', role);
      }
      const { data } = await query;
      return (data ?? []).map((n: any) => ({
        id: String(n.id),
        role: (n.role === 'manufacturer' || n.role === 'supplier' ? n.role : 'customer') as
          | 'customer'
          | 'supplier'
          | 'manufacturer',
        icon: String(n.icon || 'notifications-outline'),
        title: String(n.title || 'Notification'),
        body: String(n.body || n.message || ''),
        time: String(n.time_label || 'Recent'),
        targetRoute: n.target_route ? String(n.target_route) : undefined,
        unread: n.unread !== false && n.read !== true,
        createdAt: n.created_at ? String(n.created_at) : undefined,
        notificationType: n.notification_type ? String(n.notification_type) : undefined,
        orderId: n.order_id ? String(n.order_id) : null,
        eventKey: n.event_key ? String(n.event_key) : null,
      }));
    }
    return [];
  } catch {
    return [];
  }
}

export async function markPersistedNotificationRead(notificationId: string): Promise<void> {
  try {
    const edgeRes = await invokeSupabaseEdgeFunction('new-customer-orders', {
      action: 'notification_read',
      notificationId,
    });
    if (!edgeRes.ok && isEdgeFunctionUnavailable(edgeRes) && supabase && isSupabaseConfigured()) {
      const userId = await getCurrentAuthUserId();
      if (!userId) return;
      await supabase
        .from('notifications')
        .update({ unread: false })
        .eq('id', notificationId)
        .eq('user_id', userId);
    }
  } catch {
    // non-fatal
  }
}

export async function markAllPersistedNotificationsRead(
  role?: 'customer' | 'manufacturer' | 'supplier'
): Promise<void> {
  try {
    if (supabase && isSupabaseConfigured()) {
      const userId = await getCurrentAuthUserId();
      if (!userId) return;
      let query = supabase
        .from('notifications')
        .update({ unread: false })
        .eq('user_id', userId)
        .eq('unread', true);
      if (role) {
        query = query.eq('role', role);
      }
      await query;
    }
  } catch {
    // non-fatal
  }
}
