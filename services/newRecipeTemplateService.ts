// Recipe template library backed by Supabase (new_recipe_templates / new_recipe_template_ingredients).
// Templates are manufacturer-independent, read-only reference data. Every value is PENDING food-technologist
// validation until an admin marks the template VERIFIED. Copying a template creates the caller's own DRAFT recipe
// through new_recipe_from_template; nothing is ever auto-approved. No mock data.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

export type TemplateStatus = 'DRAFT' | 'UNDER_REVIEW' | 'VERIFIED' | 'RETIRED';

export interface TemplateIngredient {
  materialKey: string;
  materialName: string;
  quantityPerKg: number;
  unit: string;
  finishedGPerKg: number | null;
  prepLoss: number | null;
  processLoss: number | null;
  mandatory: boolean;
  isMain: boolean;
  onLiveLabel: boolean;
}

export interface TemplateProcessStep {
  n: number;
  title: string;
  equipment?: string;
  temp?: string;
  time?: string;
  result?: string;
  qc?: string;
  basis?: string;
  qty?: string;
}

export interface TemplateSummary {
  id: string;
  productId: string;
  templateCode: string;
  version: number;
  status: TemplateStatus;
  classification: string;
  shelfLifeStatus: string;
  maturationStatus: string;
  name: string;
  category: string;
  familyName: string;
  spiceLevel: string;
  ingredientCount: number;
}

export interface TemplateDetail extends TemplateSummary {
  basicInfo: Record<string, any>;
  yieldInfo: Record<string, any>;
  process: TemplateProcessStep[];
  specialInstructions: string[];
  qualityControl: string[][];
  packagingStorage: Record<string, any>;
  foodSafety: Record<string, any>;
  versionLog: any[];
  ingredients: TemplateIngredient[];
}

const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toSummary(r: any): TemplateSummary {
  const b = r.basic_info ?? {};
  return {
    id: r.id,
    productId: r.product_id,
    templateCode: r.template_code,
    version: r.version,
    status: r.status,
    classification: r.classification,
    shelfLifeStatus: r.shelf_life_status,
    maturationStatus: r.maturation_status,
    name: b.name ?? r.product_id,
    category: b.category ?? '',
    familyName: b.familyName ?? '',
    spiceLevel: b.spiceLevel ?? '',
    ingredientCount: Array.isArray(r.new_recipe_template_ingredients) ? (r.new_recipe_template_ingredients[0]?.count ?? 0) : 0,
  };
}

export async function loadTemplateSummaries(): Promise<TemplateSummary[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('new_recipe_templates')
    .select('id, product_id, template_code, version, status, classification, shelf_life_status, maturation_status, basic_info, new_recipe_template_ingredients(count)')
    .neq('status', 'RETIRED')
    .order('product_id');
  if (error) throw new Error(error.message);
  return (data ?? []).map(toSummary).sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadTemplateDetail(id: string): Promise<TemplateDetail | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('new_recipe_templates')
    .select('*, new_recipe_template_ingredients(*)')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const ings = arr<any>(data.new_recipe_template_ingredients)
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(
      (i): TemplateIngredient => ({
        materialKey: i.material_key,
        materialName: i.material_name,
        quantityPerKg: Number(i.quantity_per_kg),
        unit: i.unit,
        finishedGPerKg: num(i.finished_g_per_kg),
        prepLoss: num(i.prep_loss),
        processLoss: num(i.process_loss),
        mandatory: !!i.mandatory,
        isMain: !!i.is_main,
        onLiveLabel: !!i.on_live_label,
      })
    );
  return {
    ...toSummary({ ...data, new_recipe_template_ingredients: [{ count: ings.length }] }),
    basicInfo: data.basic_info ?? {},
    yieldInfo: data.yield_info ?? {},
    process: arr<TemplateProcessStep>(data.process),
    specialInstructions: arr<string>(data.special_instructions),
    qualityControl: arr<string[]>(data.quality_control),
    packagingStorage: data.packaging_storage ?? {},
    foodSafety: data.food_safety ?? {},
    versionLog: arr<any>(data.version_log),
    ingredients: ings,
  };
}

/**
 * Copies a template into the caller's own DRAFT recipe (server enforces approved-manufacturer and the
 * product-to-manufacturer mapping). Throws the server's real message on refusal; never fakes success.
 */
export async function copyTemplateToDraft(templateId: string, reason?: string): Promise<string> {
  if (!supabase) throw new Error('Backend is not configured.');
  const { data, error } = await supabase.rpc('new_recipe_from_template', {
    p_template_id: templateId,
    p_revision_reason: reason ?? null,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

export function useRecipeTemplates() {
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTemplates(await loadTemplateSummaries());
    } catch (e: any) {
      setError(e?.message ?? 'Could not load templates.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  return { templates, loading, error, refresh };
}

export function useRecipeTemplate(id: string | undefined) {
  const [template, setTemplate] = useState<TemplateDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (!id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    loadTemplateDetail(id)
      .then((t) => live && setTemplate(t))
      .catch((e) => live && setError(e?.message ?? 'Could not load template.'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [id]);
  return { template, loading, error };
}
