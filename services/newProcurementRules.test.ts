import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapLotRow,
  mapRequirementRow,
  parseAction,
  validateProductionInput,
  validateRequirementId,
} from '../supabase/functions/new-procurement/newProcurementRules';

const UUID = '6b1f3c2e-9d4a-4f7b-8e1a-2c3d4e5f6a7b';

test('parseAction accepts only the five documented actions', () => {
  for (const a of ['receiving_queue', 'po_from_requirement', 'list_inventory', 'create_production_batch', 'supplier_requests']) {
    assert.equal(parseAction(a), a);
  }
  assert.equal(parseAction('drop_table'), null);
  assert.equal(parseAction(undefined), null);
  assert.equal(parseAction(42), null);
});

test('validateRequirementId rejects missing or non-UUID ids', () => {
  assert.equal(validateRequirementId({ requirementId: UUID }).ok, true);
  assert.equal(validateRequirementId({ requirementId: '1 OR 1=1' }).ok, false);
  assert.equal(validateRequirementId({}).ok, false);
});

test('validateProductionInput accepts a valid batch request', () => {
  const v = validateProductionInput({ productId: 'avakaya-mango', targetKg: 25, notes: 'test', storageLocation: 'Rack A', productionDate: '2026-12-19' });
  assert.equal(v.ok, true);
  if (v.ok) {
    assert.equal(v.value.productId, 'avakaya-mango');
    assert.equal(v.value.targetKg, 25);
    assert.equal(v.value.productionDate, '2026-12-19');
    assert.equal(v.value.recipeId, null);
  }
});

test('validateProductionInput rejects bad product ids, quantities and dates', () => {
  assert.equal(validateProductionInput({ productId: '', targetKg: 5 }).ok, false);
  assert.equal(validateProductionInput({ productId: "x'; drop", targetKg: 5 }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 0 }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: -3 }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 'abc' }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: Infinity }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 100001 }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 5, productionDate: '19/12/2026' }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 5, notes: 'x'.repeat(501) }).ok, false);
  assert.equal(validateProductionInput({ productId: 'ok', targetKg: 5, recipeId: 'not-a-uuid' }).ok, false);
});

test('mapRequirementRow never marks a requirement confirmable (no PO can be created from it)', () => {
  const row = {
    id: UUID, supplier_user_id: 'u2', supplier_business_name: 'Test FPO', manufacturer_business_name: 'Test Pickles',
    ingredient_name: 'Mustard', required_quantity_kg: '40', required_quality_grade: 'Grade A', desired_delivery_date: '2027-01-05',
    manufacturer_delivery_location: 'Guntur', status: 'confirmed', supplier_response_note: '', created_at: '2026-12-01T00:00:00Z',
  };
  const item = mapRequirementRow(row, false);
  assert.equal(item.quantityOrdered, 40);
  assert.equal(item.hasPurchaseOrder, false);
  assert.equal(item.canConfirmPo, false);
  assert.match(item.confirmBlockedReason, /accepted supplier quotation/);
  assert.equal(mapRequirementRow(row, true).confirmBlockedReason, '');
});

test('mapLotRow derives available quantity from on-hand minus reserved and never goes negative', () => {
  const lot = {
    id: 'l1', lot_code: 'LOT-1', material_name: 'Gingelly oil', supplier_name: 'Test FPO', on_hand_quantity: '50', reserved_quantity: '12.5',
    unit: 'kg', quality_grade: 'Grade A', expiry_date: null, storage_location: 'Main store', received_at: '2026-12-10T08:00:00Z', status: 'ACTIVE',
  };
  const m = mapLotRow(lot);
  assert.equal(m.available_qty, 37.5);
  assert.equal(m.reserved_qty, 12.5);
  assert.equal(m.received_date, '2026-12-10');
  assert.equal(mapLotRow({ ...lot, reserved_quantity: '80' }).available_qty, 0);
});

test('mapBatchResult exposes batchId as id, the field the frontend reads', async () => {
  const { mapBatchResult } = await import('../supabase/functions/new-procurement/newProcurementRules');
  const m = mapBatchResult({ status: 'IN_PRODUCTION', batchId: 'b-1', batchCode: 'PB-1', eligibleDate: '2027-01-09' });
  assert.equal(m.id, 'b-1');
  assert.equal(m.batchCode, 'PB-1');
  assert.equal(mapBatchResult(null).id, null);
});

test('action sets: every B2B action is either implemented or explicitly not implemented, and gated by role', async () => {
  const r = await import('../supabase/functions/new-procurement/newProcurementRules');
  for (const a of ['registered_fpos', 'supplier_inbox', 'respond_request', 'dispatch_request', 'mark_viewed', 'listing_respond']) {
    assert.equal(r.parseAction(a), a, `${a} must be a known action`);
  }
  assert.deepEqual([...r.NOT_IMPLEMENTED_ACTIONS].sort(), ['dispatch_request', 'listing_respond', 'mark_viewed']);
  assert.equal(r.MANUFACTURER_ACTIONS.has('registered_fpos'), true);
  assert.equal(r.SUPPLIER_ACTIONS.has('respond_request'), true);
  assert.equal(r.MANUFACTURER_ACTIONS.has('respond_request'), false);
});

test('mapNotificationRow matches mapNotification field names', async () => {
  const { mapNotificationRow } = await import('../supabase/functions/new-procurement/newProcurementRules');
  const m = mapNotificationRow({ id: 'n1', role: 'supplier', icon: 'x', title: 'T', body: 'B', created_at: '2026-12-19T10:15:00Z', target_route: '/r', unread: true });
  assert.deepEqual(m, { id: 'n1', role: 'supplier', icon: 'x', title: 'T', body: 'B', time_label: '2026-12-19 10:15', target_route: '/r', unread: true });
});

test('mapRequirementToRecipient uses requirement id as recipient id and maps status labels', async () => {
  const { mapRequirementToRecipient } = await import('../supabase/functions/new-procurement/newProcurementRules');
  const m = mapRequirementToRecipient({
    id: 'req-1', manufacturer_user_id: 'm', manufacturer_business_name: 'Test Pickles', supplier_user_id: 's', supplier_business_name: 'Test FPO',
    ingredient_name: 'Mustard', required_quality_grade: 'Grade A', required_quantity_kg: '40', desired_delivery_date: '2027-01-05',
    manufacturer_delivery_location: 'Guntur', supplier_city: 'Chittoor', supplier_state: 'AP', additional_requirements: '', status: 'pending', supplier_response_note: '', created_at: 'c', updated_at: 'u',
  });
  assert.equal(m.id, 'req-1');
  assert.equal(m.request_id, 'req-1');
  assert.equal(m.raw_material, 'Mustard');
  assert.equal(m.required_quantity, 40);
  assert.equal(m.status, 'NEW');
  assert.equal(m.delivery_city_state, 'Chittoor, AP');
});

test('mapQuotationToQuote maps quotation statuses and uses conversation names', async () => {
  const { mapQuotationToQuote } = await import('../supabase/functions/new-procurement/newProcurementRules');
  const q = mapQuotationToQuote(
    { id: 'quo_1', conversation_id: 'c1', manufacturer_user_id: 'm', supplier_user_id: 's', material_name: 'Mustard', required_quantity: 40, unit: 'kg', required_grade: 'Grade A', expected_price: 80, quoted_price_per_unit: 75, status: 'Quoted', created_at: 'c', updated_at: 'u' },
    { manufacturerName: 'Test Pickles', supplierName: 'Test FPO' },
  );
  assert.equal(q.id, 'quo_1');
  assert.equal(q.fpo_name, 'Test FPO');
  assert.equal(q.manufacturer_name, 'Test Pickles');
  assert.equal(q.status, 'QUOTED');
  assert.equal(q.quoted_price_per_unit, 75);
  assert.equal(mapQuotationToQuote({ id: 'x', manufacturer_user_id: 'm', supplier_user_id: 's', material_name: 'a', required_quantity: 1, unit: 'kg', status: 'Sent', created_at: 'c' }).status, 'REQUESTED');
});

test('mapSupplierDirectoryRow is summary-only and never claims inventory it does not have', async () => {
  const { mapSupplierDirectoryRow } = await import('../supabase/functions/new-procurement/newProcurementRules');
  const m = mapSupplierDirectoryRow({ supplier_user_id: 's', supplier_name: 'Test FPO', city: 'Chittoor', state: 'AP', supplier_type: '', active_listings: '3', ingredient_names: ['Mustard'] });
  assert.equal(m.org_name, 'Test FPO');
  assert.equal(m.supplier_type, 'Farmer Producer Organization');
  assert.deepEqual(m.inventory, []);
  assert.equal(m.summary_only, true);
  assert.equal(m.active_listings, 3);
});
