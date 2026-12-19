// PicklePro · new-procurement (Supabase Edge Function, Deno)
// Supabase is the only backend. Every data read/write runs with the CALLER's JWT (RLS applies);
// the service-role client is used only to confirm the caller's approval status, never to read or write business rows.
// Business logic lives in existing database functions: new_start_production (FIFO lot allocation, recipe resolution),
// new_production_check. Purchase orders are created by the database trigger new_quotation_after, not here.
import { HttpError, callRpc, getAdminClient, handleError, json, preflight, readBody, requireUser, rpcError } from '../_shared/newEdgeCommon.ts';
import {
  MANUFACTURER_ACTIONS,
  SUPPLIER_ACTIONS,
  mapLotRow,
  mapBatchResult,
  mapRequirementRow,
  parseAction,
  validateProductionInput,
  validateRequirementId,
} from './newProcurementRules.ts';

const REQUIREMENT_COLUMNS =
  'id, supplier_user_id, supplier_business_name, manufacturer_business_name, ingredient_name, required_quantity_kg, required_quality_grade, desired_delivery_date, manufacturer_delivery_location, status, supplier_response_note, created_at';

/** Requirement ids that already have a purchase order, read through the caller's RLS scope. */
async function requirementIdsWithPo(userClient: any, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set<string>();
  const { data, error } = await userClient.from('new_purchase_orders').select('requirement_id').in('requirement_id', ids);
  if (error) throw rpcError(error);
  return new Set((data ?? []).map((p: any) => String(p.requirement_id)));
}

async function isApprovedSupplier(admin: ReturnType<typeof getAdminClient>, userId: string): Promise<boolean> {
  const { data, error } = await admin.rpc('new_mfg_supplier_info', { p_user_id: userId });
  if (error) throw new HttpError(500, 'Unexpected server error.');
  const row = Array.isArray(data) ? data[0] : data;
  return Boolean(row?.approved);
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');

    // 401 for missing, malformed or expired tokens.
    const { user, userClient } = await requireUser(req);
    const body = await readBody(req);

    const action = parseAction(body.action);
    if (!action) throw new HttpError(400, 'Unknown procurement action.');

    const admin = getAdminClient();

    // Role gate, checked from server-side records, never from the request body.
    if (MANUFACTURER_ACTIONS.has(action)) {
      const { data: mfgRow, error: mfgErr } = await admin.rpc('new_mfg_manufacturer_info', { p_user_id: user.id });
      if (mfgErr) throw new HttpError(500, 'Unexpected server error.');
      const mfg = Array.isArray(mfgRow) ? mfgRow[0] : mfgRow;
      if (!mfg?.approved) throw new HttpError(403, 'Only approved manufacturers can use this action.');
    } else if (SUPPLIER_ACTIONS.has(action)) {
      if (!(await isApprovedSupplier(admin, user.id))) {
        throw new HttpError(403, 'Only approved suppliers can use this action.');
      }
    }

    switch (action) {
      case 'receiving_queue': {
        const { data: rows, error } = await userClient
          .from('new_manufacturer_requirements')
          .select(REQUIREMENT_COLUMNS)
          .eq('manufacturer_user_id', user.id)
          .in('status', ['confirmed', 'fulfilled'])
          .order('created_at', { ascending: false })
          .limit(200);
        if (error) throw rpcError(error);
        const requirements = rows ?? [];
        const withPo = await requirementIdsWithPo(userClient, requirements.map((r: any) => r.id));
        return json(200, {
          ok: true,
          items: requirements.map((r: any) => mapRequirementRow(r, withPo.has(r.id))),
        });
      }

      case 'po_from_requirement': {
        const v = validateRequirementId(body);
        if (!v.ok) throw new HttpError(400, v.error);
        const { data: owned, error: ownErr } = await userClient
          .from('new_manufacturer_requirements')
          .select('id')
          .eq('id', v.value)
          .eq('manufacturer_user_id', user.id)
          .maybeSingle();
        if (ownErr) throw rpcError(ownErr);
        if (!owned) throw new HttpError(404, 'Requirement not found.');

        const { data: po, error: poErr } = await userClient
          .from('new_purchase_orders')
          .select('*')
          .eq('requirement_id', v.value)
          .eq('manufacturer_user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (poErr) throw rpcError(poErr);
        if (po) return json(200, { ok: true, alreadyExisted: true, purchaseOrder: po });

        throw new HttpError(
          409,
          'No purchase order exists for this requirement. Purchase orders are created when a supplier quotation is accepted.',
          { code: 'NO_PURCHASE_ORDER' },
        );
      }

      case 'list_inventory': {
        const { data: lots, error } = await userClient
          .from('new_raw_material_lots')
          .select('id, lot_code, material_name, supplier_name, on_hand_quantity, reserved_quantity, unit, quality_grade, expiry_date, storage_location, received_at, status')
          .eq('manufacturer_user_id', user.id)
          .order('received_at', { ascending: false })
          .limit(500);
        if (error) throw rpcError(error);
        return json(200, { ok: true, lots: (lots ?? []).map((l: any) => mapLotRow(l)) });
      }

      case 'create_production_batch': {
        const v = validateProductionInput(body);
        if (!v.ok) throw new HttpError(400, v.error);
        const input = v.value;

        // Same checks the database applies inside new_start_production, surfaced before any write.
        const check = await callRpc<any>(userClient, 'new_production_check', {
          p_product_id: input.productId,
          p_planned_kg: input.targetKg,
        });
        if (!check?.ok) {
          const first = Array.isArray(check?.errors) && check.errors.length > 0 ? String(check.errors[0]) : 'Production check failed.';
          throw new HttpError(409, first, { code: 'PRODUCTION_CHECK_FAILED' });
        }
        if (input.recipeId && check.recipeId && input.recipeId !== check.recipeId) {
          throw new HttpError(409, 'The recipe on file has changed. Reload and try again.', { code: 'RECIPE_MISMATCH' });
        }

        // Allocation is performed by the database (FIFO lots, reservations, ledger). Client allocations are ignored.
        const batch = await callRpc<any>(userClient, 'new_start_production', {
          p_product_id: input.productId,
          p_planned_kg: input.targetKg,
          p_storage_location: input.storageLocation,
          p_notes: input.notes,
          p_production_date: input.productionDate ?? new Date().toISOString().slice(0, 10),
        });
        return json(200, { ok: true, batch: mapBatchResult(batch) });
      }

      case 'supplier_requests': {
        // RLS limits this to requirements where the caller is the supplier.
        const { data: rows, error } = await userClient
          .from('new_manufacturer_requirements')
          .select(REQUIREMENT_COLUMNS)
          .eq('supplier_user_id', user.id)
          .order('created_at', { ascending: false })
          .limit(200);
        if (error) throw rpcError(error);
        const requirements = rows ?? [];
        const withPo = await requirementIdsWithPo(userClient, requirements.map((r: any) => r.id));
        return json(200, {
          ok: true,
          items: requirements.map((r: any) => mapRequirementRow(r, withPo.has(r.id))),
        });
      }
    }
  } catch (err) {
    return handleError(err);
  }
});
