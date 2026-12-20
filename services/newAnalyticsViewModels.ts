// Pure view-models for the role analytics dashboards. Input is the JSON returned by the analytics RPCs; nothing is estimated.
// Missing values (null) render as "No data" and export as blank cells; a real zero stays "0".

export interface NewKpi { label: string; value: string; hint?: string }
export interface NewChart { title: string; unit?: string; points: { label: string; value: number }[] }
export interface NewTable { title: string; headers: string[]; rows: (string | number | null)[][] }
export interface NewAnalyticsView { kpis: NewKpi[]; charts: NewChart[]; tables: NewTable[]; hasData: boolean }
export type NewSheet = { name: string; headers: string[]; rows: (string | number | boolean | null)[][] };

const NO_DATA = 'No data';
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
export const fmtCount = (v: unknown) => { const n = num(v); return n === null ? NO_DATA : String(n); };
export const fmtPct = (v: unknown) => { const n = num(v); return n === null ? NO_DATA : `${n}%`; };
export const fmtHours = (v: unknown) => { const n = num(v); return n === null ? NO_DATA : `${n} h`; };
export const fmtKg = (v: unknown) => { const n = num(v); return n === null ? NO_DATA : `${n} kg`; };
export const fmtInr = (v: unknown) => {
  const n = num(v);
  return n === null ? NO_DATA : `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
};
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const entries = (v: unknown) => Object.entries(obj(v)).map(([label, value]) => ({ label, value: Number(value) || 0 }));

export function supplierView(d: any): NewAnalyticsView {
  const r = obj(d?.requests), q = obj(d?.quotations), po = obj(d?.purchaseOrders), f = obj(d?.fulfilment), dl = obj(d?.delivery), st = obj(d?.stock);
  const materials = arr(d?.suppliedMaterials), history = arr(d?.purchaseHistory);
  const view: NewAnalyticsView = {
    kpis: [
      { label: 'Requests received', value: fmtCount(r.received) },
      { label: 'Accepted / declined', value: `${fmtCount(r.accepted)} / ${fmtCount(r.declined)}` },
      { label: 'Pending quotations', value: fmtCount(q.pending) },
      { label: 'Purchase orders', value: fmtCount(po.count), hint: `Value ${fmtInr(po.value)} · paid ${fmtInr(po.paidValue)}` },
      { label: 'Accepted-quantity rate', value: fmtPct(f.acceptedRatePct), hint: `${fmtCount(f.discrepancies)} discrepancies` },
      { label: 'On-time delivery', value: fmtPct(dl.onTimeRatePct), hint: `${fmtCount(dl.dispatched)} dispatched` },
      { label: 'Available stock', value: fmtKg(st.availableKg), hint: `Reserved ${fmtKg(st.reservedKg)} · ${fmtCount(st.listings)} listings` },
      { label: 'Sold-out listings', value: fmtCount(st.soldOutListings) },
    ],
    charts: [
      { title: 'Requests by status', points: entries(r.byStatus) },
      { title: 'Purchase orders by status', points: entries(po.byStatus) },
      { title: 'Material accepted quantity', points: materials.map((m) => ({ label: String(m.material), value: Number(m.accepted) || 0 })) },
    ],
    tables: [
      { title: 'Materials supplied', headers: ['Material', 'Unit', 'Delivered', 'Accepted', 'Rejected'], rows: materials.map((m) => [m.material, m.unit, num(m.delivered), num(m.accepted), num(m.rejected)]) },
      { title: 'Purchase history', headers: ['PO', 'Manufacturer', 'Material', 'Qty', 'Unit', 'Amount', 'Status', 'Payment', 'Date'],
        rows: history.map((h) => [h.poNumber, h.manufacturer, h.material, num(h.quantity), h.unit, num(h.totalAmount), h.status, h.paymentStatus, String(h.createdAt ?? '').slice(0, 10)]) },
    ],
    hasData: false,
  };
  view.hasData = Number(r.received) > 0 || Number(po.count) > 0 || Number(st.listings) > 0 || Number(q.pending) > 0 || materials.length > 0;
  return view;
}

export function customerView(d: any): NewAnalyticsView {
  const o = obj(d?.orders), c = obj(d?.complaints);
  const freq = arr(d?.frequentProducts), wish = arr(d?.wishlist), hist = arr(d?.deliveryHistory);
  const taste = obj(d?.tasteProfile);
  const tasteRows = Object.entries(taste).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : (v as any)] as (string | number | null)[]);
  const view: NewAnalyticsView = {
    kpis: [
      { label: 'Orders', value: fmtCount(o.count) },
      { label: 'Total spent (excl. cancelled/rejected)', value: fmtInr(o.totalValue) },
      { label: 'Paid', value: fmtInr(o.paidValue) },
      { label: 'Average order value', value: fmtInr(o.averageOrderValue) },
      { label: 'Complaints', value: fmtCount(c.count) },
      { label: 'Taste feedback given', value: fmtCount(d?.tasteFeedbackSubmitted) },
    ],
    charts: [
      { title: 'Orders by status', points: entries(o.byStatus) },
      { title: 'Most ordered products (units)', points: freq.map((p) => ({ label: String(p.productName ?? p.productId), value: Number(p.quantity) || 0 })) },
    ],
    tables: [
      { title: 'Frequent products', headers: ['Product', 'Units', 'Orders'], rows: freq.map((p) => [p.productName ?? p.productId, num(p.quantity), num(p.orders)]) },
      { title: 'Delivery history', headers: ['Order', 'Status', 'Delivered at', 'Expected'], rows: hist.map((h) => [h.orderNumber, h.status, h.deliveredAt ? String(h.deliveredAt).slice(0, 10) : null, h.expected ?? null]) },
      { title: 'Wishlist', headers: ['Product', 'Added'], rows: wish.map((w) => [w.productName ?? w.productId, String(w.addedAt ?? '').slice(0, 10)]) },
      { title: 'Taste preferences', headers: ['Attribute', 'Value'], rows: tasteRows },
    ],
    hasData: false,
  };
  view.hasData = Number(o.count) > 0 || wish.length > 0 || Number(c.count) > 0 || tasteRows.length > 0;
  return view;
}

export function adminView(d: any): NewAnalyticsView {
  const u = obj(d?.users), v = obj(d?.verification), o = obj(d?.orders), p = obj(d?.pendingVerification), op = obj(d?.operations);
  const mp = arr(d?.manufacturerPerformance), sp = arr(d?.supplierPerformance), pp = arr(d?.productPerformance);
  const view: NewAnalyticsView = {
    kpis: [
      { label: 'Customers', value: fmtCount(u.customers) },
      { label: 'Suppliers', value: fmtCount(u.suppliers) },
      { label: 'Manufacturers', value: fmtCount(u.manufacturers) },
      { label: 'Orders', value: fmtCount(o.total) },
      { label: 'Platform sales', value: fmtInr(o.platformSales), hint: `Paid ${fmtInr(o.paidValue)}` },
      { label: 'Pending verification', value: `${fmtCount(p.suppliers)} / ${fmtCount(p.manufacturers)}`, hint: 'suppliers / manufacturers' },
      { label: 'Production batches', value: fmtCount(op.productionBatches) },
      { label: 'Admin actions', value: fmtCount(op.adminActions) },
    ],
    charts: [
      { title: 'Manufacturer verification', points: entries(v.manufacturersByStatus) },
      { title: 'Supplier verification', points: entries(v.suppliersByStatus) },
      { title: 'Revenue by manufacturer (₹)', unit: '₹', points: mp.map((m) => ({ label: String(m.name ?? m.manufacturerId), value: Number(m.revenue) || 0 })) },
      { title: 'Revenue by product (₹)', unit: '₹', points: pp.slice(0, 8).map((x) => ({ label: String(x.productName ?? x.productId), value: Number(x.revenue) || 0 })) },
    ],
    tables: [
      { title: 'Manufacturer performance', headers: ['Manufacturer', 'Orders', 'Delivered', 'Rejected', 'Delivery rate', 'Revenue'], rows: mp.map((m) => [m.name, num(m.orders), num(m.delivered), num(m.rejected), num(m.deliveryRatePct), num(m.revenue)]) },
      { title: 'Supplier performance', headers: ['Supplier', 'Purchase orders', 'Value'], rows: sp.map((s) => [s.name, num(s.purchaseOrders), num(s.value)]) },
      { title: 'Product performance', headers: ['Product', 'Units', 'Revenue'], rows: pp.map((x) => [x.productName ?? x.productId, num(x.units), num(x.revenue)]) },
      { title: 'Operations', headers: ['Metric', 'Value'], rows: [['Purchase orders', num(op.purchaseOrders)], ['Supplier requests', num(op.supplierRequests)], ['Complaints', num(op.complaints)]] },
    ],
    hasData: false,
  };
  view.hasData = Number(o.total) > 0 || Number(u.customers) + Number(u.suppliers) + Number(u.manufacturers) > 0;
  return view;
}

/** KPI + tables as export sheets (CSV uses the same shape). Blank cell = missing, never 0. */
export function viewToSheets(view: NewAnalyticsView): NewSheet[] {
  return [
    { name: 'Summary', headers: ['Metric', 'Value', 'Note'], rows: view.kpis.map((k) => [k.label, k.value === NO_DATA ? null : k.value, k.hint ?? null]) },
    ...view.tables.filter((t) => t.rows.length > 0).map((t) => ({ name: t.title.slice(0, 31), headers: t.headers, rows: t.rows })),
  ];
}
