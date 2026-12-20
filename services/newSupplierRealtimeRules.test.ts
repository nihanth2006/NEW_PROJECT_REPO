import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSupplierRealtimeSpecs } from './newSupplierRealtimeRules';

const SUP = '11111111-0000-4000-8000-000000000003';
const OTHER = '11111111-0000-4000-8000-000000000006';

describe('buildSupplierRealtimeSpecs', () => {
  it('scopes every subscription to the signed-in supplier id', () => {
    const specs = buildSupplierRealtimeSpecs(SUP);
    assert.equal(specs.length, 3);
    for (const s of specs) assert.ok(s.filter?.includes(SUP), String(s.filter));
    for (const s of specs) assert.ok(!s.filter?.includes(OTHER));
  });

  it('covers purchase orders, offers and notifications with the right owner columns', () => {
    const byTable = Object.fromEntries(buildSupplierRealtimeSpecs(SUP).map((s) => [s.table, s]));
    assert.equal(byTable.new_purchase_orders?.column, 'supplier_user_id');
    assert.equal(byTable.new_open_request_offers?.column, 'supplier_user_id');
    assert.equal(byTable.notifications?.column, 'user_id');
  });

  it('returns no subscriptions without a valid UUID (no anonymous or demo identity)', () => {
    assert.deepEqual(buildSupplierRealtimeSpecs(null), []);
    assert.deepEqual(buildSupplierRealtimeSpecs(undefined), []);
    assert.deepEqual(buildSupplierRealtimeSpecs(''), []);
    assert.deepEqual(buildSupplierRealtimeSpecs('supplier-demo-user'), []);
  });

  it('rejects filter injection attempts', () => {
    assert.deepEqual(buildSupplierRealtimeSpecs(`${SUP},user_id=eq.${OTHER}`), []);
  });

  it('subscribes to requests, requirements and shipments only when asked', () => {
    const specs = buildSupplierRealtimeSpecs(SUP, ['requests', 'requirements', 'shipments']);
    const byTable = Object.fromEntries(specs.map((s) => [s.table, s]));
    assert.equal(specs.length, 3);
    // Open requests are broadcast to all approved suppliers; RLS decides who receives them.
    assert.equal(byTable.new_open_requests?.filter, null);
    assert.equal(byTable.new_manufacturer_requirements?.filter, `supplier_user_id=eq.${SUP}`);
    assert.equal(byTable.new_shipments?.filter, `supplier_user_id=eq.${SUP}`);
  });

  it('still needs a valid supplier id for the open request broadcast', () => {
    assert.deepEqual(buildSupplierRealtimeSpecs(null, ['requests']), []);
  });
});
