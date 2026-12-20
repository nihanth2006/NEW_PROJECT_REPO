import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { adaptFinishedLot, adaptPreservation, adaptProductionBatch, adaptRawLot } from './newManufacturerDataAdapters';

const root = join(__dirname, '..');

function activeSourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(root, dir))) {
    const rel = `${dir}/${name}`;
    if (name === 'node_modules' || name.startsWith('.')) continue;
    if (statSync(join(root, rel)).isDirectory()) activeSourceFiles(rel, out);
    else if (['.ts', '.tsx'].includes(extname(name)) && !/\.test\./.test(name)) out.push(rel);
  }
  return out;
}

const LEGACY_TABLES = [
  'new_preservation_records',
  'production_batches',
  'finished_inventory_lots',
  'manufacturer_inventory_lots',
  'purchase_orders',
];

describe('preservation and legacy-table contracts', () => {
  const files = [...activeSourceFiles('app'), ...activeSourceFiles('services'), ...activeSourceFiles('components')];

  it('no active source queries a legacy table', () => {
    const hits: string[] = [];
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8');
      for (const t of LEGACY_TABLES) {
        if (src.includes(`'${t}'`) || src.includes(`"${t}"`)) hits.push(`${f} -> ${t}`);
      }
    }
    assert.deepEqual(hits, []);
  });

  it('the orphaned FIFO preservation service and card are removed', () => {
    assert.throws(() => readFileSync(join(root, 'services/newFifoBatchAllocationService.ts'), 'utf8'));
    assert.throws(() => readFileSync(join(root, 'components/manufacturer/newPreservationBatchCard.tsx'), 'utf8'));
  });
});

describe('shared manufacturer data adapters', () => {
  it('maps finished stock status and jar counts without inventing values', () => {
    const lot: any = adaptFinishedLot({ batch_code: 'B1', jars_total: 10, jars_remaining: 4, status: 'ELIGIBLE' });
    assert.equal(lot.status, 'Released');
    assert.equal(lot.total_jars, 10);
    assert.equal(lot.sold_jars, 6);
    assert.equal(lot.published_to_shop, false);
    assert.equal(adaptFinishedLot({ status: 'RECALLED', jars_total: 1, jars_remaining: 1 } as any).status, 'Recalled');
  });

  it('raw lots: quality status only when quarantined, available = on hand minus reserved', () => {
    const q: any = adaptRawLot({ lot_code: 'L', on_hand_quantity: 5, reserved_quantity: 2, status: 'QUARANTINE' });
    assert.equal(q.available_qty, 3);
    assert.equal(q.quality_status, 'Quarantine');
    const ok: any = adaptRawLot({ lot_code: 'L', on_hand_quantity: 5, reserved_quantity: 0, status: 'ACTIVE' });
    assert.equal(ok.quality_status, undefined);
  });

  it('production batches carry no fabricated allocations', () => {
    const b: any = adaptProductionBatch({ id: 'x', produced_kg: null, planned_output_kg: 8, created_at: '2026-01-01' });
    assert.equal(b.actual_kg, null);
    assert.equal(b.target_kg, 8);
    assert.deepEqual(b.allocations, []);
  });

  it('preservation rows are keyed by batch id', () => {
    const p: any = adaptPreservation({ batch_id: 'b9', status: 'PRESERVING', preservation_start_date: '2026-01-02' });
    assert.equal(p.id, 'b9');
    assert.equal(p.status, 'PRESERVING');
  });
});
