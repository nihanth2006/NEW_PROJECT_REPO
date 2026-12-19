import { supabase } from '@/lib/supabase';
import type {
  CustomerOrder,
  CustomerProduct,
  FinishedBatchInventoryLot,
  ManufacturerInventoryLot,
  NotebookDigitizationRecord,
  PickleRecipe,
  ProductionBatch,
  SupplierOrder,
} from '@/types';
import { loadManufacturerIncomingSupplierOrders } from './newManufacturerIncomingPoService';
import {
  adaptCustomerProducts,
  adaptFinishedStock,
  adaptFulfilmentOrders,
  adaptInFlightBatches,
  adaptRawLots,
  adaptRecipes,
  adaptVerifiedSales,
  type BatchRow,
  type FinishedStockRow,
  type FulfillmentRow,
  type OrderItemRow,
  type ProductRow,
  type RawLotRow,
  type RecipeIngredientRow,
  type RecipeRow,
  type VerifiedSaleRow,
} from './newManufacturerForecastAdapters';
import { toSourceError, type SourceError, type SourceResult } from './newSupabaseErrorKind';

/**
 * Every input the manufacturer forecast, MRP and monthly planner need, read from the
 * authoritative new_* tables. Each source keeps its own result: a failed read is reported
 * with its real cause and is never turned into an empty list or a zero.
 */
export interface ManufacturerForecastInputs {
  userId: string;
  recipes: SourceResult<PickleRecipe[]>;
  products: SourceResult<CustomerProduct[]>;
  finishedLots: SourceResult<FinishedBatchInventoryLot[]>;
  batches: SourceResult<ProductionBatch[]>;
  rawLots: SourceResult<ManufacturerInventoryLot[]>;
  orders: SourceResult<CustomerOrder[]>;
  verifiedSales: SourceResult<NotebookDigitizationRecord[]>;
  supplierOrders: SourceResult<SupplierOrder[]>;
}

type QueryResult<T> = PromiseLike<{ data: T[] | null; error: any }>;

async function readRows<TRow, TOut>(
  source: string,
  query: QueryResult<TRow>,
  map: (data: TRow[]) => TOut[]
): Promise<SourceResult<TOut[]>> {
  try {
    const { data, error } = await query;
    if (error) return { ok: false, error: toSourceError(source, error) };
    return { ok: true, data: map(data ?? []) };
  } catch (err: any) {
    return { ok: false, error: toSourceError(source, { message: err?.message ?? String(err) }) };
  }
}

const failed = <T>(source: string, message: string): SourceResult<T> => ({
  ok: false,
  error: { kind: 'unknown', source, message } as SourceError,
});

export async function loadManufacturerForecastInputs(): Promise<ManufacturerForecastInputs> {
  if (!supabase) {
    const none = failed<any>('auth', 'Supabase is not configured.');
    return {
      userId: '',
      recipes: none,
      products: none,
      finishedLots: none,
      batches: none,
      rawLots: none,
      orders: none,
      verifiedSales: none,
      supplierOrders: none,
    };
  }
  const { data: userRes } = await supabase.auth.getUser();
  const uid = userRes.user?.id ?? '';
  if (!uid) {
    const none = failed<any>('auth', 'Sign in as an approved manufacturer to load forecast data.');
    return {
      userId: '',
      recipes: none,
      products: none,
      finishedLots: none,
      batches: none,
      rawLots: none,
      orders: none,
      verifiedSales: none,
      supplierOrders: none,
    };
  }

  const products = await readRows<ProductRow, CustomerProduct>(
    'customer_products',
    supabase.from('customer_products').select('id, name, weight_label, category, price') as any,
    adaptCustomerProducts
  );

  const recipesRaw = await readRows<RecipeRow, RecipeRow>(
    'new_recipes',
    supabase
      .from('new_recipes')
      .select('id, product_id, status, revision, maturation_days, shelf_life_days')
      .eq('manufacturer_user_id', uid) as any,
    (rows) => rows
  );
  let recipes: SourceResult<PickleRecipe[]>;
  if (!recipesRaw.ok) {
    recipes = recipesRaw as any;
  } else {
    const approvedIds = recipesRaw.data.filter((r) => r.status === 'APPROVED').map((r) => r.id);
    const ing = approvedIds.length
      ? await readRows<RecipeIngredientRow, RecipeIngredientRow>(
          'new_recipe_ingredients',
          supabase
            .from('new_recipe_ingredients')
            .select('recipe_id, material_key, material_name, quantity_per_kg, unit')
            .in('recipe_id', approvedIds) as any,
          (rows) => rows
        )
      : ({ ok: true, data: [] } as SourceResult<RecipeIngredientRow[]>);
    if (!ing.ok) {
      recipes = ing as any;
    } else {
      const productRows = products.ok ? await rowsOf(products) : [];
      recipes = {
        ok: true,
        data: adaptRecipes(recipesRaw.data, ing.data, productRows.map((p) => ({ id: p.id, name: p.name, weight_label: p.weightLabel, category: p.category, price: p.price }))),
      };
    }
  }

  const finishedLots = await readRows<FinishedStockRow, FinishedBatchInventoryLot>(
    'new_finished_batch_stock',
    supabase
      .from('new_finished_batch_stock')
      .select('id, batch_id, batch_code, product_id, size_label, grams, jars_total, jars_remaining, manufactured_on, expiry_date, status')
      .eq('manufacturer_user_id', uid) as any,
    adaptFinishedStock
  );

  const batches = await readRows<BatchRow, ProductionBatch>(
    'new_production_batches',
    supabase
      .from('new_production_batches')
      .select('id, batch_code, product_id, product_name, planned_output_kg, produced_kg, status, production_date, created_at')
      .eq('manufacturer_user_id', uid)
      .in('status', ['IN_PRODUCTION', 'MATURING', 'QC_PENDING', 'NEEDS_REVIEW']) as any,
    adaptInFlightBatches
  );

  const rawLots = await readRows<RawLotRow, ManufacturerInventoryLot>(
    'new_raw_material_lots',
    supabase
      .from('new_raw_material_lots')
      .select('id, lot_code, material_name, supplier_name, unit, on_hand_quantity, reserved_quantity, expiry_date, storage_location, received_at, status')
      .eq('manufacturer_user_id', uid)
      .in('status', ['ACTIVE', 'QUARANTINE', 'EXPIRED']) as any,
    adaptRawLots
  );

  const fulfilments = await readRows<FulfillmentRow, FulfillmentRow>(
    'new_manufacturer_order_fulfillments',
    supabase
      .from('new_manufacturer_order_fulfillments')
      .select('id, order_id, order_number, fulfillment_status, created_at, delivery_address, expected_delivery_date')
      .eq('manufacturer_id', uid) as any,
    (rows) => rows
  );
  let orders: SourceResult<CustomerOrder[]>;
  if (!fulfilments.ok) {
    orders = fulfilments as any;
  } else {
    const ids = fulfilments.data.map((f) => f.id);
    const items = ids.length
      ? await readRows<OrderItemRow, OrderItemRow>(
          'order_items',
          supabase
            .from('order_items')
            .select('fulfillment_id, product_id, product_name, size_label, quantity, unit_price, maker, image')
            .in('fulfillment_id', ids) as any,
          (rows) => rows
        )
      : ({ ok: true, data: [] } as SourceResult<OrderItemRow[]>);
    orders = items.ok
      ? { ok: true, data: adaptFulfilmentOrders(fulfilments.data, items.data) }
      : (items as any);
  }

  const verifiedSales = await readRows<VerifiedSaleRow, NotebookDigitizationRecord>(
    'new_sales_records',
    supabase
      .from('new_sales_records')
      .select('id, serial_no, sale_date, month_key, product_name, quantity, unit, unit_price, total_amount, customer_name, remarks, confidence, verified_at')
      .eq('manufacturer_user_id', uid)
      .eq('status', 'VERIFIED')
      .order('sale_date', { ascending: true })
      .limit(5000) as any,
    adaptVerifiedSales
  );

  let supplierOrders: SourceResult<SupplierOrder[]>;
  try {
    supplierOrders = { ok: true, data: await loadManufacturerIncomingSupplierOrders() };
  } catch (err: any) {
    supplierOrders = { ok: false, error: toSourceError('new_purchase_orders', { message: err?.message ?? String(err) }) };
  }

  return {
    userId: uid,
    recipes,
    products,
    finishedLots,
    batches,
    rawLots,
    orders,
    verifiedSales,
    supplierOrders,
  };
}

async function rowsOf<T>(r: SourceResult<T[]>): Promise<T[]> {
  return r.ok ? r.data : [];
}

/** The sources that failed, with their real causes. An empty array means every source loaded. */
export function failedForecastSources(inputs: ManufacturerForecastInputs): SourceError[] {
  return (Object.values(inputs) as unknown[])
    .filter((v): v is SourceResult<unknown> => typeof v === 'object' && v !== null && 'ok' in v)
    .filter((r) => !r.ok)
    .map((r) => (r as { ok: false; error: SourceError }).error);
}
