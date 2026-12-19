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
