import { supabase } from '@/lib/supabase';
import { toBatch, toIngredient } from './newBatchRowMapping';

/**
 * Read-only view of manufacturer production batches.
 *
 * Batches are created only by new_start_production (services/newMfgBackendService.ts),
 * which reserves and consumes raw stock through the ledger. This service never writes
 * batches and keeps no local copy: every value comes from new_production_batches and
 * new_batch_lot_consumption, and missing values stay undefined.
 */

const CONSUMPTION_SELECT =
  'batch_id, material_key, quantity, unit_cost, new_raw_material_lots(lot_code, material_name, unit, supplier_name)';

async function loadConsumption(batchIds: string[]): Promise<Map<string, any[]>> {
  const byBatch = new Map<string, any[]>();
  if (!supabase || batchIds.length === 0) return byBatch;
  const { data, error } = await supabase
    .from('new_batch_lot_consumption')
    .select(CONSUMPTION_SELECT)
    .in('batch_id', batchIds)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  for (const c of data ?? []) {
    const list = byBatch.get(c.batch_id) ?? [];
    list.push(c);
    byBatch.set(c.batch_id, list);
  }
  return byBatch;
}

class NewBatchService {
  async fetchAllBatches(): Promise<any[]> {
    if (!supabase) return [];
    const { data, error } = await supabase
      .from('new_production_batches')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const consumption = await loadConsumption(rows.map((r) => r.id));
    return rows.map((r) => toBatch(r, consumption.get(r.id) ?? []));
  }

  async fetchBatchById(batchId: string): Promise<any | null> {
    const cleanId = batchId.trim();
    if (!supabase || !cleanId) return null;
    const { data, error } = await supabase
      .from('new_production_batches')
      .select('*')
      .eq('id', cleanId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const consumption = await loadConsumption([data.id]);
    return toBatch(data, consumption.get(data.id) ?? []);
  }
}

export const newBatchService = new NewBatchService();
