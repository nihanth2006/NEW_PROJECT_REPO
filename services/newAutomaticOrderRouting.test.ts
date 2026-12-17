import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateAuthoritativeOrderTotals,
  computeParentOrderStatusFromFulfillments,
  groupCheckoutItemsByManufacturer,
  validateOrderStatusTransition,
} from './newCustomerOrderRules';

const ROOT = process.cwd();

function readFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n');
}

// ============================================================================
// TEST 1: Single COD Order Automatic Routing (1 item -> 1 Fulfillment)
// ============================================================================
test('TEST 1: single-item COD checkout totals & single-manufacturer fulfillment bucket preserve exact ₹ amount', () => {
  const totals = calculateAuthoritativeOrderTotals({
    items: [
      {
        productId: 'prod-001',
        name: 'Specialty Root Pickle',
        maker: 'Unit Alpha',
        sizeLabel: '250 g',
        unitPrice: 67,
        quantity: 1,
        manufacturerId: 'mfg-alpha-uuid',
      },
    ],
    deliveryCharge: 0,
    taxRate: 0,
  });

  assert.equal(totals.total, 67);
  assert.equal(totals.totalWeightGrams, 250);
  const buckets = groupCheckoutItemsByManufacturer(totals, 'UNMAPPED');
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].manufacturerId, 'mfg-alpha-uuid');
  assert.equal(buckets[0].total, 67);
});

// ============================================================================
// TEST 2: Multi-Manufacturer Checkout Splitting Without Double-Charging
// ============================================================================
test('TEST 2: multi-manufacturer single checkout splits into independent buckets whose totals sum exactly to customer total', () => {
  const totals = calculateAuthoritativeOrderTotals({
    items: [
      {
        productId: 'p-alpha',
        name: 'Mango Pickle',
        maker: 'Unit Alpha',
        sizeLabel: '500 g',
        unitPrice: 301,
        quantity: 1,
        manufacturerId: 'mfg-alpha',
      },
      {
        productId: 'p-beta',
        name: 'Gongura Pickle',
        maker: 'Unit Beta',
        sizeLabel: '250 g',
        unitPrice: 173,
        quantity: 2,
        manufacturerId: 'mfg-beta',
      },
    ],
    promoCode: 'SAVE10',
    deliveryCharge: 49,
    taxRate: 0.085,
  });

  const buckets = groupCheckoutItemsByManufacturer(totals, 'UNMAPPED');
  assert.equal(buckets.length, 2);
  const sumBucketTotals = buckets.reduce((s, b) => s + b.total, 0);
  const sumBucketSubtotals = buckets.reduce((s, b) => s + b.subtotal, 0);
  const sumBucketDelivery = buckets.reduce((s, b) => s + b.deliveryCharge, 0);
  const sumBucketTax = buckets.reduce((s, b) => s + b.tax, 0);
  const sumBucketDiscount = buckets.reduce((s, b) => s + b.discount, 0);

  assert.equal(sumBucketSubtotals, totals.subtotal);
  assert.equal(sumBucketDelivery, totals.deliveryCharge);
  assert.equal(sumBucketTax, totals.tax);
  assert.equal(sumBucketDiscount, totals.discount);
  assert.equal(sumBucketTotals, totals.total);
});

// ============================================================================
// TEST 3: Multi-Manufacturer Parent Status Rollup Blocks Premature DELIVERED
// ============================================================================
test('TEST 3: parent order never marks DELIVERED while another active manufacturer fulfillment is not DELIVERED', () => {
  const partial = computeParentOrderStatusFromFulfillments([
    { fulfillmentStatus: 'DELIVERED', routingStatus: 'ROUTED', manufacturerId: 'mfg-a' },
    { fulfillmentStatus: 'CONFIRMED', routingStatus: 'ROUTED', manufacturerId: 'mfg-b' },
  ]);
  assert.equal(partial.status, 'CONFIRMED');
  assert.equal(partial.routingStatus, 'ROUTED');

  const bothDelivered = computeParentOrderStatusFromFulfillments([
    { fulfillmentStatus: 'DELIVERED', routingStatus: 'ROUTED', manufacturerId: 'mfg-a' },
    { fulfillmentStatus: 'DELIVERED', routingStatus: 'ROUTED', manufacturerId: 'mfg-b' },
  ]);
  assert.equal(bothDelivered.status, 'DELIVERED');

  const oneCancelledOneDelivered = computeParentOrderStatusFromFulfillments([
    { fulfillmentStatus: 'CANCELLED', routingStatus: 'ROUTED', manufacturerId: 'mfg-a' },
    { fulfillmentStatus: 'DELIVERED', routingStatus: 'ROUTED', manufacturerId: 'mfg-b' },
  ]);
  assert.equal(oneCancelledOneDelivered.status, 'DELIVERED');

  const allCancelled = computeParentOrderStatusFromFulfillments([
    { fulfillmentStatus: 'CANCELLED', routingStatus: 'ROUTED', manufacturerId: 'mfg-a' },
    { fulfillmentStatus: 'CANCELLED', routingStatus: 'ROUTED', manufacturerId: 'mfg-b' },
  ]);
  assert.equal(allCancelled.status, 'CANCELLED');

  const hasUnmapped = computeParentOrderStatusFromFulfillments([
    { fulfillmentStatus: 'CONFIRMED', routingStatus: 'ROUTED', manufacturerId: 'mfg-a' },
    { fulfillmentStatus: 'NEW_ORDER', routingStatus: 'PENDING_ADMIN_RESOLUTION', manufacturerId: null },
  ]);
  assert.equal(hasUnmapped.routingStatus, 'PENDING_ADMIN_RESOLUTION');
  assert.equal(hasUnmapped.status, 'NEW_ORDER');
});

// ============================================================================
// TEST 4: Wrong-Manufacturer Isolation & Strict RLS Boundaries
// ============================================================================
test('TEST 4: unmapped and rival-manufacturer orders never leak via primaryMfg fallback or null wildcard queries', () => {
  const shared = readFile('supabase/functions/_shared/customerOrders.ts');
  const ordersEdge = readFile('supabase/functions/new-customer-orders/index.ts');
  const orderSvc = readFile('services/newCustomerOrderService.ts');
  const sql = readFile('supabase/new_automatic_order_routing_migration.sql');

  // Edge directory and routing must never use directory.primary fallback
  assert.equal(shared.includes('directory.primary'), false);
  assert.equal(ordersEdge.includes('directory.primary'), false);
  assert.equal(ordersEdge.includes('manufacturer_id.is.null'), false);
  assert.equal(ordersEdge.includes('isPrimaryMfg'), false);

  // Client fallback must never include `o.manufacturerId == null` wildcard
  assert.equal(orderSvc.includes('o.manufacturerId == null'), false);
  assert.ok(orderSvc.includes("from('new_manufacturer_order_fulfillments')"));

  // RLS strictly enforces verified Approved manufacturer or owner or Super Admin
  assert.ok(sql.includes('CREATE POLICY new_mof_select_policy'));
  assert.ok(sql.includes("lower(COALESCE(mp.status, '')) = 'approved'"));
  assert.ok(sql.includes('CREATE POLICY new_p4b_customer_orders_select'));
});

// ============================================================================
// TEST 5: Unmapped Product Handling (PENDING_ADMIN_RESOLUTION, Zero Guessing)
// ============================================================================
test('TEST 5: unmapped items route to PENDING_ADMIN_RESOLUTION without maker-string guessing or hardcoded product IDs', () => {
  const shared = readFile('supabase/functions/_shared/customerOrders.ts');
  const qaStock = readFile('app/manufacturer/newQualityFinishedStock.tsx');

  // No maker name substring guessing or hardcoded product fallback in QA release
  assert.equal(shared.includes('makerName.includes('), false);
  assert.equal(qaStock.includes("|| 'prod-mango-01'"), false);
  assert.equal(qaStock.includes('selling_price: 350'), false);

  // Unmapped items trigger PENDING_ADMIN_RESOLUTION and notify Super Admins
  assert.ok(shared.includes('PENDING_ADMIN_RESOLUTION'));
  assert.ok(shared.includes('notifySuperAdminsUnmappedOrder'));
  assert.ok(qaStock.includes('upsertProductManufacturerMappingApi'));
});

// ============================================================================
// TEST 6: Super Admin Resolution Queue & Mapping Persistence
// ============================================================================
test('TEST 6: Super Admin unmapped order resolution API & UI route fulfillments to approved manufacturers cleanly', () => {
  const ordersEdge = readFile('supabase/functions/new-customer-orders/index.ts');
  const adminScreen = readFile('app/manufacturer/newAdminOrderRouting.tsx');
  const moreTab = readFile('app/manufacturer/(tabs)/more.tsx');

  assert.ok(ordersEdge.includes('action === "admin_unmapped_orders"'));
  assert.ok(ordersEdge.includes('action === "admin_assign_fulfillment_manufacturer"'));
  assert.ok(ordersEdge.includes('action === "upsert_product_mapping"'));
  assert.ok(ordersEdge.includes('routing_status: "REASSIGNED"'));

  assert.ok(adminScreen.includes('fetchAdminUnmappedOrdersApi'));
  assert.ok(adminScreen.includes('adminAssignFulfillmentManufacturerApi'));
  assert.ok(moreTab.includes('/manufacturer/newAdminOrderRouting'));
});

// ============================================================================
// TEST 7: Checkout Idempotency & Duplicate Order Prevention
// ============================================================================
test('TEST 7: checkout passes deterministic idempotencyKey backed by SQL unique index and atomic RPC', () => {
  const payScreen = readFile('app/customer/payment.tsx');
  const createPay = readFile('supabase/functions/create-payment-order/index.ts');
  const ordersEdge = readFile('supabase/functions/new-customer-orders/index.ts');
  const sql = readFile('supabase/new_automatic_order_routing_migration.sql');

  assert.ok(payScreen.includes('getCheckoutIdempotencyKey'));
  assert.ok(payScreen.includes('idempotencyKey'));
  assert.ok(createPay.includes('idempotency_key'));
  assert.ok(ordersEdge.includes('new_create_routed_customer_order'));
  assert.ok(sql.includes('idx_customer_orders_user_idempotency'));
  assert.ok(sql.includes('CREATE OR REPLACE FUNCTION public.new_create_routed_customer_order'));
});

// ============================================================================
// TEST 8: Multi-Manufacturer Scoped FIFO Batch Allocation, Dispatch & Restore
// ============================================================================
test('TEST 8: FIFO batch allocation and dispatch/restore RPCs isolate allocations per manufacturer on multi-mfg orders', () => {
  const sql = readFile('supabase/new_automatic_order_routing_migration.sql');
  const ordersEdge = readFile('supabase/functions/new-customer-orders/index.ts');

  assert.ok(sql.includes('AND (p_manufacturer_id IS NULL OR manufacturer_id = p_manufacturer_id)'));
  assert.ok(sql.includes('new_mark_fifo_allocations_dispatched_scoped'));
  assert.ok(sql.includes('new_restore_fifo_allocations_scoped'));
  assert.ok(ordersEdge.includes('new_mark_fifo_allocations_dispatched_scoped'));
  assert.ok(ordersEdge.includes('new_restore_fifo_allocations_scoped'));
});

// ============================================================================
// TEST 9: Strict 7-Stage Sequential Fulfillment Transitions & Scoped Update
// ============================================================================
test('TEST 9: manufacturer fulfillment transitions enforce sequence and explicit delivery confirmation', () => {
  assert.equal(
    validateOrderStatusTransition({ fromStatus: 'NEW_ORDER', toStatus: 'CONFIRMED', actorRole: 'manufacturer' }).allowed,
    true
  );
  assert.equal(
    validateOrderStatusTransition({ fromStatus: 'NEW_ORDER', toStatus: 'DELIVERED', actorRole: 'manufacturer', deliveryConfirmationSource: 'MANUFACTURER_DIRECT' }).allowed,
    false
  );
  assert.equal(
    validateOrderStatusTransition({ fromStatus: 'IN_TRANSIT', toStatus: 'DELIVERED', actorRole: 'manufacturer' }).allowed,
    false
  );
  assert.equal(
    validateOrderStatusTransition({
      fromStatus: 'IN_TRANSIT',
      toStatus: 'DELIVERED',
      actorRole: 'manufacturer',
      deliveryConfirmationSource: 'MANUFACTURER_DIRECT',
    }).allowed,
    true
  );
});

// ============================================================================
// TEST 10: Manufacturer & Customer Real-Time Fulfillment Subscriptions
// ============================================================================
test('TEST 10: Manufacturer and Customer UI screens subscribe to new_manufacturer_order_fulfillments and forward fulfillmentId', () => {
  const mfgOrders = readFile('app/manufacturer/newCustomerOrders.tsx');
  const mfgDetail = readFile('app/manufacturer/newCustomerOrderDetails.tsx');
  const custOrders = readFile('app/customer/orders.tsx');
  const custDetail = readFile('app/customer/order/[id].tsx');
  const custTrack = readFile('app/customer/tracking/[id].tsx');

  assert.ok(mfgOrders.includes('authUserId'));
  assert.ok(mfgOrders.includes("table: 'new_manufacturer_order_fulfillments'"));
  assert.ok(mfgOrders.includes('fulfillmentId: order.fulfillmentId'));
  assert.ok(mfgOrders.includes('admin-unmapped-orders-banner'));

  assert.ok(mfgDetail.includes('routeFulfillmentId'));
  assert.ok(mfgDetail.includes("table: 'new_manufacturer_order_fulfillments'"));

  assert.ok(custOrders.includes("table: 'new_manufacturer_order_fulfillments'"));
  assert.ok(custOrders.includes('Awaiting Admin Assignment'));
  assert.ok(custDetail.includes("table: 'new_manufacturer_order_fulfillments'"));
  assert.ok(custTrack.includes("table: 'new_manufacturer_order_fulfillments'"));
});

// ============================================================================
// TEST 11: Customer Pre-Dispatch Cancel & Multi-Fulfillment Rollback
// ============================================================================
test('TEST 11: customer cancellation is permitted only in NEW_ORDER / CONFIRMED and blocked after PREPARING', () => {
  const newCancel = validateOrderStatusTransition({
    fromStatus: 'NEW_ORDER',
    toStatus: 'CANCELLED',
    actorRole: 'customer',
  });
  assert.equal(newCancel.allowed, true);
  assert.equal(newCancel.shouldReleaseStock, true);

  const prepCancel = validateOrderStatusTransition({
    fromStatus: 'PREPARING',
    toStatus: 'CANCELLED',
    actorRole: 'customer',
  });
  assert.equal(prepCancel.allowed, false);
});

// ============================================================================
// TEST 12: Non-Destructive SQL Migration & Razorpay Capture Security
// ============================================================================
test('TEST 12: SQL migration is non-destructive, locks RPC grants to service_role, and Razorpay verify/check preserve capture validation', () => {
  const rawSql = readFile('supabase/new_automatic_order_routing_migration.sql');
  const sql = stripSqlComments(rawSql).toUpperCase();
  const sqlWithoutRevokes = sql.replace(/\bREVOKE\b[^;]*;/g, '');

  assert.equal(/\bDROP\s+TABLE\b/.test(sql), false);
  assert.equal(/\bTRUNCATE\b/.test(sqlWithoutRevokes), false);
  assert.equal(/\bDELETE\s+FROM\b/.test(sql), false);

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS PUBLIC.NEW_PRODUCT_MANUFACTURER_MAPPINGS'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS PUBLIC.NEW_MANUFACTURER_ORDER_FULFILLMENTS'));
  assert.ok(sql.includes('GRANT EXECUTE ON FUNCTION PUBLIC.NEW_CREATE_ROUTED_CUSTOMER_ORDER'));
  assert.ok(sql.includes('TO SERVICE_ROLE'));
  assert.ok(sql.includes('REPLICA IDENTITY FULL'));
  assert.ok(sql.includes('SUPABASE_REALTIME'));

  const verifyPay = readFile('supabase/functions/verify-payment/index.ts');
  const checkPay = readFile('supabase/functions/check-payment-status/index.ts');
  assert.ok(verifyPay.includes('verifyRazorpaySignature'));
  assert.ok(verifyPay.includes('enrichConfirmedCustomerOrder'));
  assert.ok(checkPay.includes('enrichConfirmedCustomerOrder'));
});
