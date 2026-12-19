import { supabase } from '@/lib/supabase';
import {
  computeManufacturerAnalytics,
  resolveDateRange,
  type AnalyticsDatePreset,
  type ManufacturerAnalyticsDashboardData,
} from './newManufacturerAnalyticsEngine';
import { invokeSupabaseEdgeFunction } from './newSupabaseEdgeClient';

// Adapters: map the live new_* rows onto the shapes the analytics engine reads.
// Fields the new_* schema does not carry are left undefined, so the engine treats them as absent.
const adaptPurchaseOrder = (r: any) => ({
  ...r,
  source_requirement_id: r.requirement_id ?? null,
  quantity_ordered: r.quantity,
  accepted_quantity_ordered: r.quantity,
  quantity_received: r.received_quantity,
  quantity_accepted: r.accepted_quantity,
  quantity_rejected: r.rejected_quantity,
  fpo_name: r.supplier_name,
  ingredient_name: r.material_name,
  dispatched_at: r.dispatched_at,
});

const adaptRawLot = (r: any) => ({
  ...r,
  lot_id: r.lot_code,
  material_name: r.material_name,
  supplier_name: r.supplier_name,
  unit: r.unit,
  available_qty: Number(r.on_hand_quantity ?? 0) - Number(r.reserved_quantity ?? 0),
  reserved_qty: Number(r.reserved_quantity ?? 0),
  quality_status: r.status === 'QUARANTINE' ? 'Quarantine' : undefined,
});

const adaptProductionBatch = (r: any) => ({
  ...r,
  actual_kg: r.produced_kg,
  target_kg: r.planned_output_kg,
  started_at: r.created_at,
  // new_production_batches has no allocation table; the engine sees no allocations.
  allocations: [],
});

const adaptPreservation = (r: any) => ({
  ...r,
  id: r.batch_id,
  created_at: r.created_at ?? r.preservation_start_date,
});

const FINISHED_STATUS_MAP: Record<string, string> = {
  ELIGIBLE: 'Released',
  EXPIRED: 'Expired',
  RECALLED: 'Recalled',
};

const adaptFinishedLot = (r: any) => ({
  ...r,
  lot_code: r.batch_code,
  total_jars: r.jars_total,
  accepted_jars: r.jars_total,
  reserved_jars: 0,
  sold_jars: Math.max(0, Number(r.jars_total ?? 0) - Number(r.jars_remaining ?? 0)),
  status: FINISHED_STATUS_MAP[String(r.status)] ?? String(r.status),
  published_to_shop: false,
  released_at: r.manufactured_on,
});

export interface ManufacturerAnalyticsQuery {
  preset: AnalyticsDatePreset;
  customFrom?: string | null;
  customTo?: string | null;
}

export interface ManufacturerAnalyticsResponse {
  ok: boolean;
  dashboard?: ManufacturerAnalyticsDashboardData;
  source?: 'supabase-edge' | 'supabase-rpc' | 'supabase-direct';
  error?: string;
}

async function getAuthenticatedSession(): Promise<{ accessToken: string; userId: string } | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error || !data?.session?.access_token || !data?.session?.user?.id) {
    return null;
  }
  return {
    accessToken: data.session.access_token,
    userId: data.session.user.id,
  };
}

/**
 * Fetches live Manufacturer Production, Procurement & Inventory Analytics
 * strictly scoped to the authenticated Manufacturer user via Supabase Edge Function,
 * with RLS-enforced Supabase RPC & direct query fallbacks.
 */
export async function fetchManufacturerAnalyticsDashboard(
  query: ManufacturerAnalyticsQuery
): Promise<ManufacturerAnalyticsResponse> {
  const session = await getAuthenticatedSession();
  if (!session) {
    return {
      ok: false,
      error: 'Please sign in with your Manufacturer account to view live analytics.',
    };
  }

  const dateRange = resolveDateRange(query.preset, query.customFrom, query.customTo, new Date());

  // 1. Primary path: authenticated Supabase Edge Function (`new-manufacturer-analytics`)
  const edgeRes = await invokeSupabaseEdgeFunction<{
    ok: boolean;
    snapshot?: Record<string, any>;
    error?: string;
  }>('new-manufacturer-analytics', {
    range: query.preset,
    from: query.preset === 'custom' ? query.customFrom?.trim() || undefined : undefined,
    to: query.preset === 'custom' ? query.customTo?.trim() || undefined : undefined,
  });

  if (edgeRes.ok && edgeRes.data?.snapshot) {
    const snap = edgeRes.data.snapshot;
    const dashboard = computeManufacturerAnalytics(
      {
        requirements: Array.isArray(snap.requirements) ? snap.requirements : [],
        purchaseOrders: Array.isArray(snap.purchaseOrders) ? snap.purchaseOrders : [],
        materialReceipts: Array.isArray(snap.materialReceipts) ? snap.materialReceipts : [],
        inventoryLots: Array.isArray(snap.inventoryLots) ? snap.inventoryLots : [],
        rawLedger: Array.isArray(snap.rawLedger) ? snap.rawLedger : [],
        productionBatches: Array.isArray(snap.productionBatches) ? snap.productionBatches : [],
        preservationRecords: Array.isArray(snap.preservationRecords) ? snap.preservationRecords : [],
        qualityChecks: Array.isArray(snap.qualityChecks) ? snap.qualityChecks : [],
        finishedLots: Array.isArray(snap.finishedLots) ? snap.finishedLots : [],
        customerProducts: Array.isArray(snap.customerProducts) ? snap.customerProducts : [],
        recipes: Array.isArray(snap.recipes) ? snap.recipes : [],
        now: new Date(),
      },
      dateRange
    );
    return { ok: true, dashboard, source: 'supabase-edge' };
  }

  if (edgeRes.status === 400 || edgeRes.status === 401 || edgeRes.status === 403) {
    return {
      ok: false,
      error: edgeRes.error || 'Authorization error loading Manufacturer analytics.',
    };
  }

  // 2. Fallback path: authenticated RLS-enforced Supabase RPC / direct scoped queries
  if (!supabase) {
    return {
      ok: false,
      error: 'Unable to connect to Supabase.',
    };
  }

  // Try new_get_manufacturer_analytics_snapshot (SECURITY INVOKER — RLS enforced per auth.uid())
  try {
    const rpcRes = await supabase.rpc('new_get_manufacturer_analytics_snapshot', {
      p_from: dateRange.fromIso,
      p_to: dateRange.toIso,
    });
    if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
      const snap = rpcRes.data as Record<string, any>;
      const dashboard = computeManufacturerAnalytics(
        {
          requirements: Array.isArray(snap.requirements) ? snap.requirements : [],
          purchaseOrders: Array.isArray(snap.purchase_orders) ? snap.purchase_orders : [],
          materialReceipts: Array.isArray(snap.material_receipts) ? snap.material_receipts : [],
          inventoryLots: Array.isArray(snap.inventory_lots) ? snap.inventory_lots : [],
          rawLedger: Array.isArray(snap.raw_ledger) ? snap.raw_ledger : [],
          productionBatches: Array.isArray(snap.production_batches) ? snap.production_batches : [],
          preservationRecords: Array.isArray(snap.preservation_records) ? snap.preservation_records : [],
          qualityChecks: Array.isArray(snap.quality_checks) ? snap.quality_checks : [],
          finishedLots: Array.isArray(snap.finished_lots) ? snap.finished_lots : [],
          customerProducts: Array.isArray(snap.customer_products) ? snap.customer_products : [],
          recipes: Array.isArray(snap.recipes)
            ? snap.recipes.map((r: any) => ({
                id: r.id ? String(r.id) : undefined,
                productId: r.product_id ? String(r.product_id) : undefined,
                productName: r.product_name ? String(r.product_name) : undefined,
                recipeName: r.recipe_name ? String(r.recipe_name) : undefined,
                version: r.version ? String(r.version) : undefined,
                defaultCuringDays: Number(r.default_curing_days ?? 0) || undefined,
              }))
            : [],
          now: new Date(),
        },
        dateRange
      );
      return { ok: true, dashboard, source: 'supabase-rpc' };
    }
  } catch {
    // RPC may not be deployed yet — continue to direct RLS-enforced table selects
  }

  try {
    const uid = session.userId;
    const [
      reqRes,
      poRes,
      receiptsRes,
      invRes,
      ledgerRes,
      batchesRes,
      presRes,
      finRes,
      productsRes,
    ] = await Promise.all([
      supabase.from('new_manufacturer_requirements').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_purchase_orders').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_material_receipts').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_raw_material_lots').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_raw_material_ledger').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_production_batches').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_batch_preservation').select('*').eq('manufacturer_user_id', uid),
      supabase.from('new_finished_batch_stock').select('*').eq('manufacturer_user_id', uid),
      supabase
        .from('customer_products')
        .select('id, name, category, weight_label, price, is_available, manual_out_of_stock, out_of_stock_reason')
        .order('name', { ascending: true }),
    ]);

    const firstCriticalErr = poRes.error || invRes.error || batchesRes.error || finRes.error || productsRes.error;
    if (firstCriticalErr) {
      return {
        ok: false,
        error: `Live analytics query failed: ${firstCriticalErr.message}`,
      };
    }

    const dashboard = computeManufacturerAnalytics(
      {
        requirements: reqRes.error ? [] : (reqRes.data ?? []),
        purchaseOrders: (poRes.data ?? []).map(adaptPurchaseOrder),
        materialReceipts: receiptsRes.error ? [] : (receiptsRes.data ?? []),
        inventoryLots: (invRes.data ?? []).map(adaptRawLot),
        rawLedger: ledgerRes.error ? [] : (ledgerRes.data ?? []),
        productionBatches: (batchesRes.data ?? []).map(adaptProductionBatch),
        preservationRecords: presRes.error ? [] : (presRes.data ?? []).map(adaptPreservation),
        finishedLots: (finRes.data ?? []).map(adaptFinishedLot),
        customerProducts: productsRes.data ?? [],
        now: new Date(),
      },
      dateRange
    );

    return { ok: true, dashboard, source: 'supabase-direct' };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Unable to load Manufacturer analytics from Supabase.',
    };
  }
}
