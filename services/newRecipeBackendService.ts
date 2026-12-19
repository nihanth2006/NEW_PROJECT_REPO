// Manufacturer recipes backed by Supabase (new_recipes / new_recipe_ingredients). No mock recipes.
// Versioning is internal (immutable snapshots on approval); the UI only ever sees the current recipe.
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from './newMfgBackendService';
import type { PickleRecipeRecord, RecipeIngredient, RecipeVersion } from './newRecipeService';

const STATUS_LABEL: Record<string, RecipeVersion['status']> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Pending Approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  ARCHIVED: 'Archived',
};

export async function loadRecipeRecords(): Promise<PickleRecipeRecord[]> {
  if (!supabase) return [];
  const [prod, rec] = await Promise.all([
    supabase.from('customer_products').select('id, name, category').eq('is_active', true).order('name'),
    supabase
      .from('new_recipes')
      .select('id, product_id, status, revision, shelf_life_days, maturation_days, process_notes, created_at, reviewed_at, new_recipe_ingredients(id, material_name, quantity_per_kg, unit)')
      .neq('status', 'ARCHIVED'),
  ]);
  const byProduct = new Map<string, any>();
  // Prefer APPROVED, then SUBMITTED, DRAFT, REJECTED for display.
  const rank: Record<string, number> = { APPROVED: 0, SUBMITTED: 1, DRAFT: 2, REJECTED: 3 };
  for (const r of rec.data ?? []) {
    const cur = byProduct.get(r.product_id);
    if (!cur || (rank[r.status] ?? 9) < (rank[cur.status] ?? 9)) byProduct.set(r.product_id, r);
  }
  return (prod.data ?? []).map((p: any) => {
    const r = byProduct.get(p.id);
    if (!r) {
      return { productId: p.id, pickleName: p.name, category: p.category ?? '', recipeId: '—', currentVersion: '', versions: [], hasRecipe: false };
    }
    const ingredients: RecipeIngredient[] = (r.new_recipe_ingredients ?? []).map((i: any) => ({
      id: i.id,
      name: i.material_name,
      category: 'Seasoning',
      quantity: Number(i.quantity_per_kg),
      unit: i.unit,
      qualityGrade: '',
      specification: '',
      mandatory: true,
      allergenInfo: '',
    }));
    const version: RecipeVersion = {
      versionNumber: String(r.revision),
      recipeName: `${p.name} recipe`,
      ingredients,
      preparationInstructions: r.process_notes ? String(r.process_notes).split('\n').filter(Boolean) : [],
      preservationRequirements: {
        method: '',
        durationDays: r.maturation_days == null ? null : Number(r.maturation_days),
        storageConditions: '',
        shelfLifeMonths: r.shelf_life_days == null ? null : Math.round(Number(r.shelf_life_days) / 30),
      },
      expectedYieldKg: null,
      batchSizeKg: null,
      preparationDurationHours: null,
      status: STATUS_LABEL[r.status] ?? 'Draft',
      createdBy: '',
      createdDate: String(r.created_at ?? '').slice(0, 10),
      modificationReason: '',
      approvalDate: r.reviewed_at ? String(r.reviewed_at).slice(0, 10) : undefined,
    };
    return {
      productId: p.id,
      pickleName: p.name,
      category: p.category ?? '',
      recipeId: `REC-${String(r.id).slice(0, 8).toUpperCase()}`,
      currentVersion: version.versionNumber,
      versions: [version],
      hasRecipe: true,
    };
  });
}

export function useNewRecipes() {
  const [records, setRecords] = useState<PickleRecipeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setRecords(await loadRecipeRecords());
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  const getByProductId = useCallback((id: string) => records.find((r) => r.productId === id) ?? null, [records]);
  return { records, loading, refresh, getByProductId };
}

/** Manufacturer saves a draft (or edits their open draft) and optionally submits it for admin approval. */
export async function saveRecipeForApproval(args: {
  productId: string;
  shelfLifeDays: number | null;
  maturationDays: number | null;
  processNotes: string;
  ingredients: { materialName: string; quantityPerKg: number; unit?: string }[];
  submit: boolean;
  evidenceReference?: string;
}): Promise<string> {
  const id = await newMfgBackend.recipeSave(args.productId, args.shelfLifeDays, args.maturationDays, args.processNotes, args.ingredients);
  if (args.evidenceReference && args.evidenceReference.length >= 10) await newMfgBackend.recipeSetEvidence(id, args.evidenceReference);
  if (args.submit) await newMfgBackend.recipeSubmit(id);
  return id;
}
