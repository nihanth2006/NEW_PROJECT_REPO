import test from 'node:test';
import assert from 'node:assert/strict';
import { adminView, customerView, supplierView, viewToSheets } from './newAnalyticsViewModels';
import { canViewAnalytics } from './newAnalyticsAccess';
import { newSheetsToCsv, newSheetsToXlsx } from './newReportExport';

test('supplier empty payload: no data markers, not zeros, hasData false', () => {
  const v = supplierView({ requests: { received: 0, byStatus: {} }, quotations: { pending: 0 }, purchaseOrders: { count: 0, value: 0, paidValue: 0, byStatus: {} },
    fulfilment: { acceptedRatePct: null, discrepancies: 0 }, delivery: { dispatched: 0, onTimeRatePct: null }, stock: { listings: 0, availableKg: null, reservedKg: null, soldOutListings: 0 },
    suppliedMaterials: [], purchaseHistory: [] });
  assert.equal(v.hasData, false);
  assert.equal(v.kpis.find((k) => k.label === 'On-time delivery')!.value, 'No data');
  assert.equal(v.kpis.find((k) => k.label === 'Requests received')!.value, '0');
  assert.equal(v.kpis.find((k) => k.label === 'Available stock')!.value, 'No data');
});
test('supplier populated payload', () => {
  const v = supplierView({ requests: { received: 5, accepted: 3, declined: 2, byStatus: { confirmed: 3, rejected: 2 } }, quotations: { pending: 1 },
    purchaseOrders: { count: 2, value: 1000, paidValue: 400, byStatus: { PAID: 1 } }, fulfilment: { acceptedRatePct: 95.5, discrepancies: 1 },
    delivery: { dispatched: 2, onTimeRatePct: 50 }, stock: { listings: 2, availableKg: 60, reservedKg: 40, soldOutListings: 0 },
    suppliedMaterials: [{ material: 'Chilli', unit: 'kg', delivered: 10, accepted: 9, rejected: 1 }], purchaseHistory: [] });
  assert.equal(v.hasData, true);
  assert.equal(v.charts[0].points.length, 2);
  assert.equal(v.kpis.find((k) => k.label === 'On-time delivery')!.value, '50%');
  assert.equal(v.tables[0].rows[0][3], 9);
});
test('customer view: own data, average NULL stays No data', () => {
  const v = customerView({ orders: { count: 0, byStatus: {}, totalValue: 0, paidValue: 0, averageOrderValue: null }, frequentProducts: [], wishlist: [], deliveryHistory: [], tasteProfile: null, complaints: { count: 0 }, tasteFeedbackSubmitted: 0 });
  assert.equal(v.hasData, false);
  assert.equal(v.kpis.find((k) => k.label === 'Average order value')!.value, 'No data');
});
test('admin view builds revenue charts and pending verification', () => {
  const v = adminView({ users: { customers: 2, suppliers: 2, manufacturers: 1 }, verification: { manufacturersByStatus: { APPROVED: 1 }, suppliersByStatus: {} },
    orders: { total: 15, platformSales: 2529, paidValue: 0 }, manufacturerPerformance: [{ name: 'Test Pickles', orders: 15, delivered: 3, rejected: 3, deliveryRatePct: 20, revenue: 2529 }],
    supplierPerformance: [], productPerformance: [], pendingVerification: { suppliers: 1, manufacturers: 0 }, operations: { productionBatches: 0, adminActions: 4 } });
  assert.equal(v.hasData, true);
  assert.equal(v.charts[2].points[0].value, 2529);
  assert.match(v.kpis.find((k) => k.label === 'Platform sales')!.value, /2,529/);
});
test('sheets export: blank for missing, xlsx is a zip', () => {
  const v = customerView({ orders: { count: 1, byStatus: { DELIVERED: 1 }, totalValue: 500, paidValue: 0, averageOrderValue: null }, frequentProducts: [], wishlist: [], deliveryHistory: [{ orderNumber: 'PP-1', status: 'DELIVERED', deliveredAt: null, expected: null }], tasteProfile: null, complaints: { count: 0 } });
  const sheets = viewToSheets(v);
  const csv = newSheetsToCsv(sheets);
  assert.ok(csv.includes('Average order value,,'));
  const x = newSheetsToXlsx(sheets);
  assert.equal(x[0], 0x50); assert.equal(x[1], 0x4b);
});
test('access rules per role', () => {
  const base = { signedIn: true, roles: [] as string[] };
  assert.equal(canViewAnalytics('customer', { signedIn: false, roles: [] }), false);
  assert.equal(canViewAnalytics('customer', { ...base, roles: ['customer'] }), true);
  assert.equal(canViewAnalytics('supplier', { ...base, roles: ['supplier'], supplierApproved: false }), false);
  assert.equal(canViewAnalytics('supplier', { ...base, roles: ['supplier'], supplierApproved: true }), true);
  assert.equal(canViewAnalytics('supplier', { ...base, roles: ['customer'] }), false);
  assert.equal(canViewAnalytics('manufacturer', { ...base, roles: ['manufacturer'], manufacturerApproved: true }), true);
  assert.equal(canViewAnalytics('manufacturer', { ...base, roles: ['supplier'], supplierApproved: true }), false);
  assert.equal(canViewAnalytics('admin', { ...base, roles: ['verification_admin'] }), false);
  assert.equal(canViewAnalytics('admin', { ...base, roles: ['super_admin'], isSuperAdmin: true }), true);
});
