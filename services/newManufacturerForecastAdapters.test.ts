import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adaptCustomerProducts,
  adaptFinishedStock,
  adaptFulfilmentOrders,
  adaptInFlightBatches,
  adaptRawLots,
  adaptRecipes,
  adaptVerifiedSales,
} from './newManufacturerForecastAdapters';

describe('adaptRecipes', () => {
  it('keeps only APPROVED recipes and reads quantities per kg', () => {
    const out = adaptRecipes(
      [
        { id: 'r1', product_id: 'p1', status: 'APPROVED', revision: 2, maturation_days: 10, shelf_life_days: 365 },
        { id: 'r2', product_id: 'p2', status: 'DRAFT', revision: 1, maturation_days: null, shelf_life_days: null },
      ],
      [{ recipe_id: 'r1', material_key: 'mango', material_name: 'Mango', quantity_per_kg: '0.5', unit: 'kg' }],
      [{ id: 'p1', name: 'Mango Pickle', weight_label: '250 g', category: 'Pickle', price: 200 }]
    );
    assert.equal(out.length, 1);
    assert.equal(out[0].productName, 'Mango Pickle');
    assert.equal(out[0].approvalStatus, 'Approved');
    assert.equal(out[0].baseYieldKg, 1);
    assert.equal(out[0].ingredients[0].quantity, 0.5);
    assert.equal(out[0].defaultPackaging.jarSize, '250 g');
  });
});

describe('adaptInFlightBatches', () => {
  it('maps in-flight statuses only and never invents actual output', () => {
    const base = {
      batch_code: 'B1',
      product_id: 'p1',
      product_name: 'Mango Pickle',
      planned_output_kg: 40,
      production_date: null,
      created_at: null,
    };
    const out = adaptInFlightBatches([
      { id: 'a', produced_kg: null, status: 'IN_PRODUCTION', ...base },
      { id: 'b', produced_kg: 38, status: 'QC_PENDING', ...base },
      { id: 'c', produced_kg: 38, status: 'QC_APPROVED', ...base },
    ]);
    assert.deepEqual(out.map((b) => b.id), ['a', 'b']);
    assert.equal(out[0].status, 'IN PROGRESS');
    assert.equal(out[1].status, 'QUALITY REVIEW');
    assert.equal(out[0].actualKg, 0);
    assert.equal(out[1].actualKg, 38);
  });
});

describe('adaptFinishedStock', () => {
  it('maps ELIGIBLE to Released and drops statuses outside the forecast set', () => {
    const row = {
      id: 'f1',
      batch_id: 'b1',
      batch_code: 'B1',
      product_id: 'p1',
      size_label: '250 g',
      grams: 250,
      jars_total: 100,
      jars_remaining: 60,
      manufactured_on: null,
      expiry_date: null,
    };
    const out = adaptFinishedStock([
      { ...row, status: 'ELIGIBLE' },
      { ...row, id: 'f2', status: 'SOMETHING_ELSE' },
    ]);
    assert.equal(out.length, 1);
    assert.equal(out[0].status, 'Released');
    assert.equal(out[0].acceptedJars, 100);
    assert.equal(out[0].soldJars, 40);
  });
});

describe('adaptRawLots', () => {
  it('maps quality states and excludes depleted lots', () => {
    const row = {
      id: 'l',
      lot_code: 'L',
      material_name: 'Mango',
      supplier_name: null,
      unit: 'kg',
      on_hand_quantity: '12.5',
      reserved_quantity: '2',
      expiry_date: null,
      storage_location: null,
      received_at: null,
    };
    const out = adaptRawLots([
      { ...row, status: 'ACTIVE' },
      { ...row, id: 'l2', status: 'QUARANTINE' },
      { ...row, id: 'l3', status: 'DEPLETED' },
    ]);
    assert.deepEqual(out.map((l) => l.qualityStatus), ['Accepted', 'Quarantined']);
    assert.equal(out[0].availableQty, 12.5);
    assert.equal(out[0].reservedQty, 2);
  });
});

describe('adaptFulfilmentOrders', () => {
  it('maps fulfilment states and excludes RETURN_REQUESTED from the forecast', () => {
    const fulfil = (id: string, status: string) => ({
      id,
      order_id: `o-${id}`,
      order_number: null,
      fulfillment_status: status,
      created_at: null,
      delivery_address: null,
      expected_delivery_date: null,
    });
    const out = adaptFulfilmentOrders(
      [fulfil('1', 'NEW_ORDER'), fulfil('2', 'DELIVERED'), fulfil('3', 'CANCELLED'), fulfil('4', 'RETURN_REQUESTED')],
      []
    );
    assert.deepEqual(out.map((o) => o.status), ['CONFIRMED', 'DELIVERED', 'CANCELLED']);
  });
});

describe('adaptVerifiedSales', () => {
  it('returns no records for no rows (never a synthetic record)', () => {
    assert.deepEqual(adaptVerifiedSales([]), []);
  });
});

describe('adaptCustomerProducts', () => {
  it('maps catalogue rows without inventing a price', () => {
    const out = adaptCustomerProducts([{ id: 'p1', name: 'Mango', weight_label: null, category: null, price: null }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].name, 'Mango');
  });
});
