// Admin recipe workflow client (new_recipe_workflow_01): review queue, validation report, audit trail and
// evidence-backed entry of validated template values. Server RPCs enforce every rule; nothing is stored locally.
import { supabase } from '@/lib/supabase';
import { newMfgBackend } from '@/services/newMfgBackendService';

export type QueueStatus = 'SUBMITTED' | 'REJECTED' | 'APPROVED' | 'DRAFT';

export interface QueuedRecipe {
  recipeId: string;
  productId: string;
  productName: string;
  manufacturerName: string;
  revision: number;
  status: string;
  shelfLifeDays: number | null;
  maturationDays: number | null;
  evidenceReference: string;
  submittedAt: string | null;
  rejectionReason: string | null;
  ingredients: { materialName: string; quantityPerKg: number; unit: string }[];
  processNotes: string;
  templateCode: string | null;
}

export interface ValidationCheck {
  key: string;
  ok: boolean;
  message: string;
}

export interface RecipeAuditEntry {
  id: number;
  event: string;
  fromStatus: string | null;
  toStatus: string | null;
  detail: Record<string, any>;
  actorRole: string;
  createdAt: string;
}

function client() {
  if (!supabase) throw new Error('Backend is not configured.');
  return supabase;
}

export async function loadRecipeQueue(status: QueueStatus): Promise<QueuedRecipe[]> {
  const { data, error } = await client().rpc('new_admin_recipe_queue', { p_status: status });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any): QueuedRecipe => ({
    recipeId: r.recipe_id,
    productId: r.product_id,
    productName: r.product_name,
    manufacturerName: r.manufacturer_name ?? 'Manufacturer',
    revision: r.revision,
    status: r.status,
    shelfLifeDays: r.shelf_life_days,
    maturationDays: r.maturation_days,
    evidenceReference: r.evidence_reference ?? '',
    submittedAt: r.submitted_at,
    rejectionReason: r.rejection_reason,
    ingredients: (Array.isArray(r.ingredients) ? r.ingredients : []).map((i: any) => ({
      materialName: i.materialName,
      quantityPerKg: Number(i.quantityPerKg),
      unit: i.unit,
    })),
    processNotes: r.process_notes ?? '',
    templateCode: r.template_code,
  }));
}

export async function loadValidationReport(recipeId: string): Promise<{ checks: ValidationCheck[]; readyForApproval: boolean }> {
  const { data, error } = await client().rpc('new_recipe_validation_report', { p_recipe_id: recipeId });
  if (error) throw new Error(error.message);
  return { checks: (data?.checks ?? []) as ValidationCheck[], readyForApproval: !!data?.readyForApproval };
}

export async function loadRecipeAudit(recipeId: string): Promise<RecipeAuditEntry[]> {
  const { data, error } = await client()
    .from('new_recipe_audit')
    .select('id, event, from_status, to_status, detail, actor_role, created_at')
    .eq('recipe_id', recipeId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((a: any): RecipeAuditEntry => ({
    id: Number(a.id),
    event: a.event,
    fromStatus: a.from_status,
    toStatus: a.to_status,
    detail: a.detail ?? {},
    actorRole: a.actor_role,
    createdAt: a.created_at,
  }));
}

export const setRecipeEvidence = (recipeId: string, evidence: string) => newMfgBackend.recipeSetEvidence(recipeId, evidence);
export const approveRecipe = (recipeId: string) => newMfgBackend.recipeReview(recipeId, true);
export const rejectRecipe = (recipeId: string, reason: string) => newMfgBackend.recipeReview(recipeId, false, reason);

export async function recordTemplateValidation(args: {
  templateId: string;
  shelfLifeDays: number | null;
  maturationDays: number | null;
  evidenceReference: string;
  validatedByName: string;
}): Promise<void> {
  const { error } = await client().rpc('new_admin_template_set_validation', {
    p_template_id: args.templateId,
    p_shelf_life_days: args.shelfLifeDays,
    p_maturation_days: args.maturationDays,
    p_evidence_reference: args.evidenceReference,
    p_validated_by_name: args.validatedByName,
  });
  if (error) throw new Error(error.message);
}

export async function verifyTemplate(templateId: string): Promise<void> {
  const { error } = await client().rpc('new_recipe_template_verify', { p_template_id: templateId });
  if (error) throw new Error(error.message);
}

export interface TemplateValidationRow {
  templateId: string;
  productName: string;
  templateCode: string;
  status: string;
  shelfLifeDays: number | null;
  shelfLifeStatus: string;
  maturationDays: number | null;
  maturationStatus: string;
}

export async function loadTemplateValidationRows(): Promise<TemplateValidationRow[]> {
  const { data, error } = await client()
    .from('new_recipe_templates')
    .select('id, template_code, status, shelf_life_days, shelf_life_status, maturation_days, maturation_status, basic_info')
    .neq('status', 'RETIRED')
    .order('template_code');
  if (error) throw new Error(error.message);
  return (data ?? []).map((t: any): TemplateValidationRow => ({
    templateId: t.id,
    productName: t.basic_info?.name ?? t.template_code,
    templateCode: t.template_code,
    status: t.status,
    shelfLifeDays: t.shelf_life_days,
    shelfLifeStatus: t.shelf_life_status,
    maturationDays: t.maturation_days,
    maturationStatus: t.maturation_status,
  }));
}
