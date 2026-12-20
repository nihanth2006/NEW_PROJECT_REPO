// Preservation / maturation record access. All writes go through database RPCs (the tables are read-only for clients).
import { supabase } from '@/lib/supabase';

export interface NewPreservationRecord {
  batchId: string;
  recipeId: string;
  recipeSnapshotId: string;
  preservationStartDate: string;
  requirements: { processNotes?: string; shelfLifeDays?: number; maturationDays?: number };
  status: 'PRESERVING' | 'MATURATION_COMPLETE';
  completedOn: string | null;
  completionNotes: string | null;
}
export interface NewPreservationObservation {
  id: string;
  observedOn: string;
  observation: string;
  temperatureC: number | null;
  humidityPct: number | null;
  phValue: number | null;
  containerOk: boolean | null;
}

/** Parses an optional numeric form field. Blank stays null (never 0); invalid input is reported, not guessed. */
export function parseOptionalNumber(raw: string): { ok: true; value: number | null } | { ok: false } {
  const t = raw.trim();
  if (t === '') return { ok: true, value: null };
  const n = Number(t);
  return Number.isFinite(n) ? { ok: true, value: n } : { ok: false };
}

export async function loadPreservation(batchId: string): Promise<{ record: NewPreservationRecord | null; observations: NewPreservationObservation[]; error?: string }> {
  if (!supabase) return { record: null, observations: [], error: 'Supabase is not configured.' };
  const [rec, obs] = await Promise.all([
    supabase.from('new_batch_preservation').select('*').eq('batch_id', batchId).maybeSingle(),
    supabase.from('new_batch_preservation_observations').select('*').eq('batch_id', batchId).order('observed_on', { ascending: false }).order('created_at', { ascending: false }),
  ]);
  if (rec.error || obs.error) return { record: null, observations: [], error: (rec.error ?? obs.error)!.message };
  const r: any = rec.data;
  return {
    record: r ? {
      batchId: r.batch_id, recipeId: r.recipe_id, recipeSnapshotId: r.recipe_snapshot_id, preservationStartDate: r.preservation_start_date,
      requirements: r.requirements ?? {}, status: r.status, completedOn: r.completed_on, completionNotes: r.completion_notes,
    } : null,
    observations: (obs.data ?? []).map((o: any) => ({
      id: o.id, observedOn: o.observed_on, observation: o.observation, temperatureC: o.temperature_c, humidityPct: o.humidity_pct, phValue: o.ph_value, containerOk: o.container_ok,
    })),
  };
}

export async function addObservation(input: { batchId: string; text: string; observedOn?: string; temperatureC: number | null; humidityPct: number | null; ph: number | null; containerOk: boolean | null }): Promise<{ error?: string }> {
  if (!supabase) return { error: 'Supabase is not configured.' };
  const { error } = await supabase.rpc('new_preservation_add_observation', {
    p_batch_id: input.batchId, p_observation: input.text, p_observed_on: input.observedOn ?? new Date().toISOString().slice(0, 10),
    p_temperature_c: input.temperatureC, p_humidity_pct: input.humidityPct, p_ph: input.ph, p_container_ok: input.containerOk,
  });
  return error ? { error: error.message } : {};
}

export async function completeMaturation(batchId: string, notes: string): Promise<{ error?: string }> {
  if (!supabase) return { error: 'Supabase is not configured.' };
  const { error } = await supabase.rpc('new_preservation_complete', { p_batch_id: batchId, p_notes: notes });
  return error ? { error: error.message } : {};
}
