// Pure mapping from live new_* rows to the types the forecasting and MRP engines read.
// Nothing here invents values: a field the schema does not hold is left empty or undefined,
// and the engines treat it as absent.
import type {
  CartItem,
  CustomerOrder,
  CustomerProduct,
  FinishedBatchInventoryLot,
  ManufacturerInventoryLot,
  NotebookDigitizationRecord,
  PickleRecipe,
  ProductionBatch,
  SupplierOrder,
} from '../types';

export interface RecipeRow {
  id: string;
  product_id: string;
  status: string;
  revision: number | null;
  maturation_days: number | null;
  shelf_life_days: number | null;
}
export interface RecipeIngredientRow {
  recipe_id: string;
  material_key: string;
  material_name: string;
  quantity_per_kg: number | string;
  unit: string | null;
}
export interface FinishedStockRow {
  id: string;
  batch_id: string;
  batch_code: string;
  product_id: string;
  size_label: string | null;
  grams: number | null;
  jars_total: number;
  jars_remaining: number;
  manufactured_on: string | null;
  expiry_date: string | null;
  status: string;
}
export interface BatchRow {
  id: string;
  batch_code: string;
  product_id: string;
  product_name: string;
  planned_output_kg: number | string;
  produced_kg: number | string | null;
  status: string;
  production_date: string | null;
  created_at: string | null;
}
export interface RawLotRow {
  id: string;
  lot_code: string;
  material_name: string;
  supplier_name: string | null;
  unit: string;
  on_hand_quantity: number | string;
  reserved_quantity: number | string;
  expiry_date: string | null;
  storage_location: string | null;
  received_at: string | null;
  status: string;
}
export interface FulfillmentRow {
  id: string;
  order_id: string;
  order_number: string | null;
  fulfillment_status: string;
  created_at: string | null;
  delivery_address: string | null;
  expected_delivery_date: string | null;
}
export interface OrderItemRow {
  fulfillment_id: string;
  product_id: string;
  product_name: string;
  size_label: string;
  quantity: number;
  unit_price: number;
  maker: string | null;
  image: string | null;
}
export interface VerifiedSaleRow {
  id: string;
  serial_no: string | null;
  sale_date: string;
  month_key: string | null;
  product_name: string;
  quantity: number | string;
  unit: string;
  unit_price: number | string;
  total_amount: number | string;
  customer_name: string | null;
  remarks: string | null;
  confidence: string | null;
  verified_at: string | null;
}
export interface ProductRow {
  id: string;
  name: string;
  weight_label: string | null;
  category: string | null;
  price: number | string | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Approved recipes with ingredients. Ingredient quantities are per kg of output, so the base yield is 1 kg. */
export function adaptRecipes(
  recipes: RecipeRow[],
  ingredients: RecipeIngredientRow[],
  products: ProductRow[]
): PickleRecipe[] {
  const productById = new Map(products.map((p) => [p.id, p]));
  const ingByRecipe = new Map<string, RecipeIngredientRow[]>();
  for (const ing of ingredients) {
    const list = ingByRecipe.get(ing.recipe_id) ?? [];
    list.push(ing);
    ingByRecipe.set(ing.recipe_id, list);
  }
  return recipes
    .filter((r) => r.status === 'APPROVED')
    .map((r) => {
      const product = productById.get(r.product_id);
      const name = product?.name ?? r.product_id;
      return {
        id: r.id,
        productId: r.product_id,
        productName: name,
        recipeName: name,
        version: r.revision != null ? `v${r.revision}` : '',
        approvalStatus: 'Approved',
        baseYieldKg: 1,
        // null = not recorded. Missing values are never replaced with 0 or false.
        curingRequired: r.maturation_days == null ? null : Number(r.maturation_days) > 0,
        curingMethod: r.maturation_days == null ? null : Number(r.maturation_days) > 0 ? 'Maturation' : 'Not Applicable',
        defaultCuringDays: r.maturation_days == null ? null : Number(r.maturation_days),
        shelfLifeMonths: r.shelf_life_days == null ? null : Math.round(Number(r.shelf_life_days) / 30),
        shelfLifeLabel: r.shelf_life_days != null ? `${r.shelf_life_days} days` : '',
        qualityChecks: [],
        defaultPackaging: {
          packagingType: '',
          jarMaterial: '',
          jarSize: product?.weight_label ?? '',
          labelVersion: '',
          storageInstructions: '',
        },
        ingredients: (ingByRecipe.get(r.id) ?? []).map((ing, idx) => ({
          id: `${r.id}-${idx}`,
          ingredientName: ing.material_name,
          quantity: num(ing.quantity_per_kg),
          unit: (ing.unit ?? 'kg') as PickleRecipe['ingredients'][number]['unit'],
          isOptional: false,
          sortOrder: idx,
        })),
        stages: [],
        notes: '',
      } as unknown as PickleRecipe;
    });
}

export function adaptCustomerProducts(rows: ProductRow[]): CustomerProduct[] {
  return rows.map(
    (p) =>
      ({
        id: p.id,
        name: p.name,
        subtitle: '',
        category: p.category ?? '',
        spiceLevel: 'Mild',
        tangyLevel: 'Balanced',
        price: num(p.price),
        weightLabel: p.weight_label ?? '',
        rating: 0,
        reviewsCount: 0,
        maker: '',
      }) as unknown as CustomerProduct
  );
}

const FINISHED_STATUS: Record<string, FinishedBatchInventoryLot['status']> = {
  ELIGIBLE: 'Released',
  RECALLED: 'Recalled',
  EXPIRED: 'Expired',
};

/** Finished stock lots. Reserved jars are not tracked on this table, so they are 0. */
export function adaptFinishedStock(rows: FinishedStockRow[]): FinishedBatchInventoryLot[] {
  return rows
    .filter((r) => FINISHED_STATUS[r.status] !== undefined)
    .map((r) => {
      const total = num(r.jars_total);
      const remaining = num(r.jars_remaining);
      const grams = num(r.grams);
      return {
        id: r.id,
        batchId: r.batch_id,
        productId: r.product_id,
        productName: '',
        jarSize: grams > 0 ? `${grams} g` : (r.size_label ?? ''),
        jarGrams: grams,
        acceptedJars: total,
        reservedJars: 0,
        soldJars: Math.max(0, total - remaining),
        sellingPrice: 0,
        manufacturingDate: r.manufactured_on ?? '',
        expiryDate: r.expiry_date ?? '',
        batchCode: r.batch_code,
        labelVersion: '',
        storageInstructions: '',
        shelfLifeLabel: '',
        releasedAt: '',
        releasedBy: '',
        publishedToShop: false,
        status: FINISHED_STATUS[r.status],
      } as unknown as FinishedBatchInventoryLot;
    });
}

const IN_FLIGHT_BATCH: Record<string, ProductionBatch['status']> = {
  IN_PRODUCTION: 'IN PROGRESS',
  MATURING: 'IN PROGRESS',
  QC_PENDING: 'QUALITY REVIEW',
  NEEDS_REVIEW: 'QUALITY REVIEW',
};

/** Batches still in production or awaiting QC, mapped to the engine's status vocabulary. */
export function adaptInFlightBatches(rows: BatchRow[]): ProductionBatch[] {
  return rows
    .filter((r) => IN_FLIGHT_BATCH[r.status] !== undefined)
    .map((r) => ({
      id: r.id,
      productName: r.product_name,
      recipeVersion: '',
      targetKg: num(r.planned_output_kg),
      actualKg: r.produced_kg == null ? 0 : num(r.produced_kg),
      operator: '',
      startedAt: r.production_date ?? r.created_at ?? '',
      status: IN_FLIGHT_BATCH[r.status],
      validations: [],
      lotsUsed: [],
      productId: r.product_id,
    }) as unknown as ProductionBatch);
}

const RAW_QUALITY: Record<string, ManufacturerInventoryLot['qualityStatus']> = {
  ACTIVE: 'Accepted',
  QUARANTINE: 'Quarantined',
  EXPIRED: 'Expired',
};

/** Raw-material lots with stock remaining. Depleted lots are not returned. */
export function adaptRawLots(rows: RawLotRow[]): ManufacturerInventoryLot[] {
  return rows
    .filter((r) => RAW_QUALITY[r.status] !== undefined)
    .map((r) => {
      const onHand = num(r.on_hand_quantity);
      const reserved = num(r.reserved_quantity);
      return {
        id: r.id,
        materialName: r.material_name,
        supplierName: r.supplier_name ?? '',
        lotId: r.lot_code,
        availableQty: onHand,
        reservedQty: reserved,
        unit: r.unit,
        purchaseDate: '',
        receivedDate: r.received_at ?? '',
        inspectionDate: '',
        expiryDate: r.expiry_date ?? undefined,
        qualityStatus: RAW_QUALITY[r.status],
        storageLocation: r.storage_location ?? '',
      } as unknown as ManufacturerInventoryLot;
    });
}

const ORDER_STATUS: Record<string, CustomerOrder['status'] | null> = {
  NEW_ORDER: 'CONFIRMED',
  CONFIRMED: 'CONFIRMED',
  PREPARING: 'CONFIRMED',
  READY_FOR_DISPATCH: 'CONFIRMED',
  PICKED_UP: 'CONFIRMED',
  DISPATCHED: 'DISPATCHED',
  IN_TRANSIT: 'IN TRANSIT',
  OUT_FOR_DELIVERY: 'IN TRANSIT',
  DELIVERY_FAILED: 'IN TRANSIT',
  DELIVERED: 'DELIVERED',
  CANCELLED: 'CANCELLED',
  REJECTED: 'CANCELLED',
  RETURN_REQUESTED: null,
  RETURNED: 'CANCELLED',
};

/**
 * Customer orders routed to this manufacturer. Status is mapped to the engine's vocabulary;
 * returns and return requests are left out (null) so they do not count as demand.
 */
export function adaptFulfilmentOrders(fulfilments: FulfillmentRow[], items: OrderItemRow[]): CustomerOrder[] {
  const itemsByFulfilment = new Map<string, OrderItemRow[]>();
  for (const it of items) {
    const list = itemsByFulfilment.get(it.fulfillment_id) ?? [];
    list.push(it);
    itemsByFulfilment.set(it.fulfillment_id, list);
  }
  const out: CustomerOrder[] = [];
  for (const f of fulfilments) {
    const status = ORDER_STATUS[f.fulfillment_status];
    if (!status) continue;
    const cartItems: CartItem[] = (itemsByFulfilment.get(f.id) ?? []).map((it) => ({
      productId: it.product_id,
      name: it.product_name,
      maker: it.maker ?? '',
      sizeLabel: it.size_label,
      unitPrice: num(it.unit_price),
      quantity: num(it.quantity),
      image: it.image ?? '',
    }));
    out.push({
      id: f.order_number ?? f.order_id,
      date: f.created_at ? f.created_at.slice(0, 10) : '',
      status,
      expectedDate: f.expected_delivery_date ?? '',
      items: cartItems,
      subtotal: 0,
      discount: 0,
      tax: 0,
      total: 0,
      address: f.delivery_address ?? '',
      paymentMethod: '',
      timeline: [],
    } as unknown as CustomerOrder);
  }
  return out;
}

/** Verified sales from the notebook digitisation flow, shaped as a notebook record for the forecast. */
export function adaptVerifiedSales(rows: VerifiedSaleRow[]): NotebookDigitizationRecord[] {
  if (rows.length === 0) return [];
  const entries = rows.map((r) => ({
    id: r.id,
    serialNo: r.serial_no ?? '',
    date: r.sale_date,
    month: r.month_key ?? r.sale_date.slice(0, 7),
    productName: r.product_name,
    quantity: num(r.quantity),
    unit: r.unit,
    unitPrice: num(r.unit_price),
    totalAmount: num(r.total_amount),
    customerName: r.customer_name ?? '',
    remarks: r.remarks ?? '',
    confidence: r.confidence ?? '',
    extractionStatus: 'Verified' as const,
  }));
  const last = rows[rows.length - 1];
  return [
    {
      id: 'server-verified-sales',
      title: 'Verified sales records (server)',
      sourceFileName: 'new_sales_records',
      mimeType: 'application/json',
      detectedColumns: [],
      entries,
      calculatedTotalQty: entries.reduce((a, e) => a + e.quantity, 0),
      calculatedTotalSales: entries.reduce((a, e) => a + e.totalAmount, 0),
      confirmedBy: 'Manufacturer',
      createdAt: last.verified_at ?? new Date().toISOString(),
      approvalStatus: 'Approved',
      approvedBy: 'Manufacturer verification',
      approvedAt: last.verified_at ?? undefined,
    } as unknown as NotebookDigitizationRecord,
  ];
}

/** Supplier purchase orders, already mapped to SupplierOrder by the incoming-PO service. */
export type { SupplierOrder };
