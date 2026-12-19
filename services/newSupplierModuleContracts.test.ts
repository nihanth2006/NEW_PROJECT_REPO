import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const migrationFiles = readdirSync(join(root, 'supabase')).filter((f) => f.endsWith('.sql'));
const allSql = migrationFiles.map((f) => read(`supabase/${f}`)).join('\n');

const SUPPLIER_SCREENS = [
  'app/supplier/(tabs)/index.tsx', 'app/supplier/(tabs)/orders.tsx', 'app/supplier/(tabs)/deliveries.tsx', 'app/supplier/(tabs)/more.tsx',
  'app/supplier/newSupplierOrderDetail.tsx', 'app/supplier/newManageDelivery.tsx', 'app/supplier/newSupplierInvoices.tsx',
  'app/supplier/newSupplierProfile.tsx', 'app/supplier/newFpoProfile.tsx', 'app/supplier/newSupplierQuality.tsx',
  'app/supplier/newSupplierAuditLogs.tsx', 'app/supplier/newSupplierQuotations.tsx', 'app/supplier/newGodownDetail.tsx',
  'app/supplier/newSupplierSettings.tsx',
];
const SUPPLIER_OPS_FILES = [...SUPPLIER_SCREENS, 'services/newSupplierOpsService.ts', 'services/newSupplierOpsRules.ts', 'components/common/newSupplierOpsUi.tsx'];

describe('supplier module contracts', () => {
  it('new supplier files start with "new" (screens in tabs/legacy routes excepted)', () => {
    for (const f of ['services/newSupplierOpsService.ts', 'services/newSupplierOpsRules.ts', 'components/common/newSupplierOpsUi.tsx',
      'supabase/new_supplier_01_shipments_invoices_ledger.sql', 'supabase/tests/new_supplier_01_tests.sql']) {
      assert.ok(existsSync(join(root, f)), f);
      assert.match(f.split('/').pop()!, /^new/);
    }
  });

  it('supplier screens never read mock or local-store business data', () => {
    for (const f of SUPPLIER_SCREENS) {
      const src = read(f);
      assert.doesNotMatch(src, /INITIAL_SUPPLIER|pickleData|data\/mock/, f);
      assert.doesNotMatch(src, /s\.(supplierOrders|invoices|shipments|quotations|incomingRequests|fpoQuotes|qualityRecords)\b/, f);
    }
  });

  it('removed invented fallbacks stay removed', () => {
    for (const f of ['app/supplier/(tabs)/index.tsx', 'app/supplier/(tabs)/more.tsx']) {
      const src = read(f);
      assert.doesNotMatch(src, /GreenHarvest|Chittoor|FPO-REG|Registered FPO/, f);
    }
  });

  it('supplier operations code does not touch payment integration or secrets', () => {
    for (const f of SUPPLIER_OPS_FILES) {
      const src = read(f);
      assert.doesNotMatch(src, /create-payment-order|verify-payment|check-payment-status|new-b2b-payments|new-razorpay-webhook|RAZORPAY_|checkout\.razorpay|service_role|SERVICE_ROLE/, f);
    }
  });

  it('supplier ops code only uses Supabase (no express, no fetch to other backends)', () => {
    for (const f of SUPPLIER_OPS_FILES) {
      const src = read(f);
      assert.doesNotMatch(src, /from ['"]express['"]|require\(['"]express['"]\)|axios|fetch\(['"]http/, f);
    }
  });

  it('every RPC and relation the supplier ops service calls exists in a migration', () => {
    const svc = read('services/newSupplierOpsService.ts');
    for (const m of svc.matchAll(/\.rpc\('([a-z0-9_]+)'/g)) {
      assert.match(allSql, new RegExp(`function public\\.${m[1]}\\b`), `rpc ${m[1]}`);
    }
    for (const m of svc.matchAll(/\.from\('([a-z0-9_]+)'\)/g)) {
      assert.match(allSql, new RegExp(`(table|view)( if not exists)? public\\.${m[1]}\\b`), `relation ${m[1]}`);
    }
  });

  it('the godown RPC the Supplier Hub service calls now exists in a migration', () => {
    const hub = read('services/newSupplierHubService.ts');
    for (const m of hub.matchAll(/\.rpc\('([a-z0-9_]+)'/g)) {
      assert.match(allSql, new RegExp(`function public\\.${m[1]}\\b`), `rpc ${m[1]}`);
    }
  });

  it('the supplier migration is additive and never alters payment objects', () => {
    const sql = read('supabase/new_supplier_01_shipments_invoices_ledger.sql');
    assert.doesNotMatch(sql, /drop\s+table|truncate\s|delete\s+from\s+public\.(?!new_)/i);
    assert.doesNotMatch(sql, /(alter|create or replace)[^;]*\b(new_supplier_payment_requests|new_b2b_payment_[a-z_]+|new_payments|new_payment_events)\b/i);
    // payment history is only ever read
    for (const m of sql.matchAll(/(insert into|update|delete from)\s+public\.new_supplier_payment_history/gi)) assert.fail(m[0]);
    assert.match(sql, /rowsecurity|enable row level security/i);
  });

  it('shipment and invoice writes are RPC-only for clients', () => {
    const sql = read('supabase/new_supplier_01_shipments_invoices_ledger.sql');
    assert.match(sql, /revoke all on[^;]*new_shipments[^;]*from anon, authenticated/);
    assert.doesNotMatch(sql, /grant\s+(insert|update|delete|all)[^;]*new_(shipments|supplier_invoices|supplier_invoice_receipts|stock_transfers)[^;]*to authenticated/i);
    assert.match(sql, /new-shipment-proofs/);
  });

  it('shipment stage list in the UI rules matches the database stage order', () => {
    const sql = read('supabase/new_supplier_01_shipments_invoices_ledger.sql');
    const rules = read('services/newSupplierOpsRules.ts');
    for (const st of ['PREPARING', 'ORDER_PREPARED', 'PACKAGING_COMPLETED', 'READY_FOR_DISPATCH', 'DISPATCHED', 'IN_TRANSIT', 'REACHED_DESTINATION', 'DELIVERED']) {
      assert.ok(sql.includes(`'${st}'`), `sql ${st}`);
      assert.ok(rules.includes(`'${st}'`), `rules ${st}`);
    }
  });

  it('supplier layout registers the new routes and keeps exactly four tabs', () => {
    const layout = read('app/supplier/_layout.tsx');
    for (const r of ['newSupplierOrderDetail', 'newManageDelivery', 'newSupplierInvoices', 'newFpoProfile', 'newSupplierAuditLogs', 'newGodownDetail']) assert.match(layout, new RegExp(r));
    const tabs = read('app/supplier/(tabs)/_layout.tsx');
    assert.equal((tabs.match(/<Tabs\.Screen/g) ?? []).length, 4);
  });

  it('privacy policy lives in its own migration; the ops migration does not touch it', () => {
    const ops = read('supabase/new_supplier_01_shipments_invoices_ledger.sql');
    const pol = read('supabase/new_supplier_02_listing_privacy_policy.sql');
    assert.ok(!/ingredients_market_read/.test(ops));
    assert.ok(/create policy ingredients_market_read on public\.new_supplier_ingredients/.test(pol));
    assert.ok(!/create (table|function)|alter table|grant |revoke /.test(pol));
  });
});
