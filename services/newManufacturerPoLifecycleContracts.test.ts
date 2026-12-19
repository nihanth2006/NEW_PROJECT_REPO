import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

// Legacy tables that the manufacturer purchase-order and delivery lifecycle must no longer query.
const LEGACY_TABLES = [
  'purchase_orders',
  'production_batches',
  'manufacturer_inventory_lots',
  'finished_inventory_lots',
  'new_preservation_records',
  'fpo_request_recipients',
  'fpo_quotes',
];

const LIFECYCLE_FILES = [
  'services/newPurchaseOrderLifecycleService.ts',
  'services/newManufacturerAnalyticsService.ts',
  'services/newManufacturerIncomingPoService.ts',
  'app/manufacturer/demand-forecasting.tsx',
];

describe('manufacturer PO lifecycle contracts', () => {
  for (const file of LIFECYCLE_FILES) {
    it(`${file} queries no legacy table`, () => {
      const src = read(file);
      for (const table of LEGACY_TABLES) {
        assert.equal(
          src.includes(`'${table}'`),
          false,
          `${file} still references legacy table '${table}'`,
        );
      }
    });
  }

  it('the dead delivery-tracking service has been removed', () => {
    assert.throws(() => read('services/newDeliveryTrackingService.ts'));
  });

  it('demand forecasting no longer reads supplierOrders from the mock store', () => {
    const src = read('app/manufacturer/demand-forecasting.tsx');
    assert.equal(/\(s\) => s\.supplierOrders\b/.test(src), false);
    assert.match(src, /loadManufacturerForecastInputs/);
    assert.match(read('services/newManufacturerForecastInputService.ts'), /loadManufacturerIncomingSupplierOrders/);
  });

  it('incoming PO mapping reads new_purchase_orders scoped to the manufacturer', () => {
    const src = read('services/newManufacturerIncomingPoService.ts');
    assert.match(src, /from\('new_purchase_orders'\)/);
    assert.match(src, /eq\('manufacturer_user_id', uid\)/);
  });
});
