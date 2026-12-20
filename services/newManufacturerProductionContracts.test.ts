import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toBatch, toIngredient } from './newBatchRowMapping';

const root = join(__dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('manufacturer production and inventory write paths', () => {
  it('batch creation goes only through new_start_production', () => {
    const src = read('services/newMfgBackendService.ts');
    assert.match(src, /rpc<any>\('new_start_production'/);
  });

  it('newBatchService is read-only and keeps no local copy', () => {
    const src = read('services/newBatchService.ts');
    assert.equal(/\.(insert|upsert|update|delete)\(/.test(src), false, 'newBatchService must not write');
    assert.equal(src.includes('localStorage'), false, 'newBatchService must not use local storage');
    assert.equal(src.includes("'new_production_batches'"), true);
  });

  it('the cost simulator no longer creates batches or writes snapshots', () => {
    const src = read('app/manufacturer/tools/cost-simulator.tsx');
    assert.equal(src.includes('createProductionBatch'), false);
    assert.equal(src.includes('saveBatchSnapshot'), false);
    assert.match(src, /\/manufacturer\/newBatchRecipeVerification/);
  });

  it('the repository has no writes to the legacy production or inventory tables', () => {
    const src = read('data/repositories/b2bSupabaseRepository.ts');
    assert.equal(src.includes(".from('production_batches')"), false);
    assert.equal(src.includes(".from('manufacturer_inventory_lots')"), false);
  });

  it('the store no longer routes batch lifecycle actions through the repository', () => {
    const src = read('store/useAppStore.ts');
    assert.equal(src.includes('saveStructuredProductionBatch'), false);
    assert.equal(src.includes('releaseProductionBatchRemote'), false);
  });

  it('the retired Phase-1 production service is removed', () => {
    assert.throws(() => read('services/newPhase1ProductionService.ts'));
  });
});

describe('newBatchService row mapping', () => {
  it('maps a batch row to the fields the screens read, with no defaults', () => {
    const batch = toBatch(
      {
        id: 'b1',
        batch_code: 'NP-001',
        product_name: 'Mango Pickle',
        product_id: 'p1',
        recipe_id: 'r1',
        recipe_snapshot_id: 's1',
        status: 'MATURING',
        planned_output_kg: 10,
        produced_kg: 9.5,
        wastage_kg: 0.5,
        storage_location: '',
        notes: '',
        created_at: '2026-12-01T00:00:00Z',
      },
      [],
    );
    assert.equal(batch.batch_id, 'b1');
    assert.equal(batch.batch_code, 'NP-001');
    assert.equal(batch.pickle_name, 'Mango Pickle');
    assert.equal(batch.target_kg, 10);
    assert.equal(batch.produced_kg, 9.5);
    assert.equal(batch.manufacturing_location, undefined);
    assert.equal(batch.approval_notes, undefined);
    assert.deepEqual(batch.ingredient_snapshot, []);
  });

  it('computes a line total only when a unit cost was recorded', () => {
    const priced = toIngredient(
      { batch_id: 'b1', material_key: 'mango', quantity: 2.5, unit_cost: 40, new_raw_material_lots: { lot_code: 'L1', material_name: 'Mango', unit: 'kg', supplier_name: 'Farm Co' } },
      0,
    );
    assert.equal(priced.lineTotal, 100);
    assert.equal(priced.lotCode, 'L1');
    assert.equal(priced.supplier, 'Farm Co');

    const unpriced = toIngredient(
      { batch_id: 'b1', material_key: 'salt', quantity: 1, unit_cost: null, new_raw_material_lots: [{ lot_code: 'L2', material_name: 'Salt', unit: 'kg' }] },
      1,
    );
    assert.equal(unpriced.lineTotal, undefined);
    assert.equal(unpriced.name, 'Salt');
  });
});
