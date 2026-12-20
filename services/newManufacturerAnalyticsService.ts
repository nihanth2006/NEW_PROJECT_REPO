import { supabase } from '@/lib/supabase';
import {
  computeManufacturerAnalytics,
  resolveDateRange,
  type AnalyticsDatePreset,
  type ManufacturerAnalyticsDashboardData,
} from './newManufacturerAnalyticsEngine';
import { adaptPurchaseOrder, adaptRawLot, adaptProductionBatch, adaptPreservation, adaptFinishedLot } from './newManufacturerDataAdapters';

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
 * strictly scoped to the authenticated Manufacturer user by RLS on every table read.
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

  // Live data comes from RLS-scoped table reads as the signed-in manufacturer (auth.uid()).
  // (Earlier builds first called a `new-manufacturer-analytics` Edge Function and a
  // `new_get_manufacturer_analytics_snapshot` RPC; neither exists in this backend, so every load produced
  // two 404s before reaching this path. Those dead calls were removed; the data and calculations are unchanged.)
  if (!supabase) {
    return { ok: false, error: 'Unable to connect to Supabase.' };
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
        .select('id, name, category, weight_label, price, is_available, manual_out_of_stock, available_jars')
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
