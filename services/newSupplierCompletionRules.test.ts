import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { billableInvoiceQuantity, canSupplierDeclinePo } from './newSupplierOpsRules';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('invoice billable quantity (mirrors new_supplier_generate_invoice, migration 07)', () => {
  it('nothing is billable before the manufacturer inspects the delivery', () => {
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 0, acceptedQuantity: 0 }), null);
    assert.equal(billableInvoiceQuantity({ quantity: 5, receivedQuantity: null, acceptedQuantity: null }), null);
  });
  it('bills only the accepted quantity after inspection', () => {
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 10, acceptedQuantity: 8 }), 8);
  });
  it('has nothing to bill when inspection accepted nothing', () => {
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 10, acceptedQuantity: 0 }), null);
  });
  it('supplementary invoice bills only accepted quantity not yet billed', () => {
    // partial delivery: 6 accepted and billed; later 3 more accepted -> 3 billable
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 10, acceptedQuantity: 9 }, 6), 3);
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 10, acceptedQuantity: 9 }, 9), null);
    assert.equal(billableInvoiceQuantity({ quantity: 10, receivedQuantity: 10, acceptedQuantity: 9 }, 12), null);
    assert.equal(billableInvoiceQuantity({ quantity: 1, receivedQuantity: 1, acceptedQuantity: 0.7 }, 0.4), 0.3);
  });
  it('migration 07 enforces billed <= accepted in the database and keeps one ORIGINAL per PO', () => {
    const sql = read('supabase/new_supplier_07_pay_now_supplementary_invoices.sql');
    assert.match(sql, /v_qty := coalesce\(p\.accepted_quantity, 0\) - v_billed/);
    assert.match(sql, /if v_billed \+ new\.quantity > p\.accepted_quantity then/);
    assert.match(sql, /create unique index if not exists new_supplier_invoices_one_original_per_po/);
    assert.match(sql, /before insert on public\.new_supplier_invoices/);
    // the original invoice is never updated by the generator
    assert.doesNotMatch(sql, /update public\.new_supplier_invoices/);
  });
  it('migration 07 Pay Now RPC is service-role only and requires the buying manufacturer', () => {
    const sql = read('supabase/new_supplier_07_pay_now_supplementary_invoices.sql');
    assert.match(sql, /revoke all on function public\.new_b2b_payment_open_by_manufacturer\(uuid, uuid, text, text\) from public, anon, authenticated/);
    assert.match(sql, /p\.manufacturer_user_id <> p_manufacturer_user_id/);
  });
});

describe('supplier may decline a purchase order (mirrors new_po_update_status CANCELLED rule)', () => {
  it('allows declining an unpaid order awaiting payment', () => {
    assert.equal(canSupplierDeclinePo({ status: 'AWAITING_PAYMENT', paymentStatus: 'UNPAID' }), true);
  });
  it('allows declining a credit order before anything is received', () => {
    assert.equal(canSupplierDeclinePo({ status: 'CONFIRMED', paymentStatus: 'CREDIT', receivedQuantity: 0 }), true);
  });
  it('refuses paid, dispatched, received or partially received orders', () => {
    assert.equal(canSupplierDeclinePo({ status: 'CONFIRMED', paymentStatus: 'PAID', receivedQuantity: 0 }), false);
    assert.equal(canSupplierDeclinePo({ status: 'DISPATCHED', paymentStatus: 'CREDIT', receivedQuantity: 0 }), false);
    assert.equal(canSupplierDeclinePo({ status: 'CONFIRMED', paymentStatus: 'CREDIT', receivedQuantity: 2 }), false);
    assert.equal(canSupplierDeclinePo({ status: 'CANCELLED', paymentStatus: 'UNPAID' }), false);
  });
  it('the service sends a reason through the existing RPC, never a direct table write', () => {
    const src = read('services/newSupplierOpsService.ts');
    assert.match(src, /declinePurchaseOrder[\s\S]{0,400}rpc\('new_po_update_status'[\s\S]{0,80}p_status: 'CANCELLED'/);
    assert.doesNotMatch(src, /from\('new_purchase_orders'\)\.update/);
  });
});

describe('migration 05: godown photos and dispatch stock', () => {
  const sql = read('supabase/new_supplier_05_godown_photos_and_dispatch_stock.sql');
  it('validates godown photo paths server-side (owner folder, no traversal, max 6)', () => {
    assert.match(sql, /create trigger new_godown_photo_guard\s+before insert or update of photo_paths, supplier_user_id on public\.new_supplier_godowns/);
    assert.match(sql, /new\.supplier_user_id::text \|\| '\/product-photos\/%'/);
    assert.match(sql, /position\('\.\.' in v_path\) > 0/);
    assert.match(sql, /jsonb_array_length\(new\.photo_paths\) > 6/);
  });
  it('dispatch deducts linked listing stock under a row lock and refuses over-dispatch', () => {
    assert.match(sql, /from public\.new_supplier_ingredients where id = sh\.ingredient_id and supplier_user_id = v_uid for update/);
    assert.match(sql, /if l\.available_quantity_kg < sh\.quantity then/);
    assert.match(sql, /available_quantity_kg = available_quantity_kg - sh\.quantity,\s+sold_quantity_kg = sold_quantity_kg \+ sh\.quantity/);
    assert.match(sql, /'app\.new_stock_change_type', 'SOLD'/);
  });
  it('is additive: no drop table, no delete, no truncate', () => {
    for (const f of ['supabase/new_supplier_05_godown_photos_and_dispatch_stock.sql', 'supabase/new_supplier_06_invoice_accepted_quantity.sql']) {
      const s = read(f).replace(/--.*$/gm, '');
      assert.doesNotMatch(s, /drop\s+table|truncate|delete\s+from|drop\s+schema|drop\s+function/i, f);
    }
  });
});

describe('frontend wiring', () => {
  it('manufacturer notification loader no longer calls the supplier-only inbox action', () => {
    const src = read('data/repositories/b2bSupabaseRepository.ts');
    const fn = src.slice(src.indexOf('async hydrateNotifications'), src.indexOf('async hydrateB2BState'));
    assert.doesNotMatch(fn, /supplier_inbox/);
    assert.match(fn, /from\('notifications'\)[\s\S]*\.eq\('user_id', userRes\.user\.id\)/);
  });
  it('legacy supplier routes render real screens instead of redirecting', () => {
    for (const f of ['app/supplier/quotation/[id].tsx', 'app/supplier/dispatch/[id].tsx', 'app/supplier/quality-certificates/[id].tsx', 'app/supplier/publish-raw-material.tsx']) {
      const src = read(f);
      assert.doesNotMatch(src, /router\.replace|<Redirect/, f);
      assert.match(src, /export \{ default \} from/, f);
    }
  });
  it('supplier dashboard and order detail subscribe to live changes', () => {
    assert.match(read('app/supplier/(tabs)/index.tsx'), /subscribeSupplierChanges\(supplierUserId/);
    assert.match(read('app/supplier/newSupplierOrderDetail.tsx'), /subscribeSupplierChanges\(supplierUserId[\s\S]{0,80}\['orders', 'shipments'\]/);
  });
});
