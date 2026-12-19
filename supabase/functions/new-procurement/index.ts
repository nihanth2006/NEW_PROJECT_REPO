// PicklePro · new-procurement (Supabase Edge Function, Deno)
// Supabase is the only backend. Every data read/write runs with the CALLER's JWT (RLS applies);
// the service-role client is used only to confirm the caller's approval status, never to read or write business rows.
// Business logic lives in existing database functions: new_start_production (FIFO lot allocation, recipe resolution),
// new_production_check. Purchase orders are created by the database trigger new_quotation_after, not here.
import { HttpError, callRpc, getAdminClient, handleError, json, preflight, readBody, requireUser, rpcError } from '../_shared/newEdgeCommon.ts';
import {
  MANUFACTURER_ACTIONS,
  SUPPLIER_ACTIONS,
  isUuid,
  mapBatchResult,
  mapLotRow,
  mapNotificationRow,
  mapQuotationToQuote,
  mapRequirementRow,
  mapRequirementToQuote,
  mapRequirementToRecipient,
  mapSupplierDirectoryRow,
  parseAction,
  validateProductionInput,
  validateRequirementId,
} from './newProcurementRules.ts';

const REQUIREMENT_COLUMNS_FULL =
  'id, manufacturer_user_id, manufacturer_business_name, supplier_user_id, supplier_business_name, ingredient_name, required_quantity_kg, required_quality_grade, desired_delivery_date, manufacturer_delivery_location, additional_requirements, supplier_city, supplier_state, status, supplier_response_note, created_at, updated_at';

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

    // Role gate, checked from server-side records, never from the request body.
    // The service-role client is created only where a role check needs it.
    if (MANUFACTURER_ACTIONS.has(action)) {
      const admin = getAdminClient();
      const { data: mfgRow, error: mfgErr } = await admin.rpc('new_mfg_manufacturer_info', { p_user_id: user.id });
      if (mfgErr) throw new HttpError(500, 'Unexpected server error.');
      const mfg = Array.isArray(mfgRow) ? mfgRow[0] : mfgRow;
      if (!mfg?.approved) throw new HttpError(403, 'Only approved manufacturers can use this action.');
    } else if (SUPPLIER_ACTIONS.has(action)) {
      if (!(await isApprovedSupplier(getAdminClient(), user.id))) {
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
      case 'registered_fpos': {
        // new_supplier_directory: approved suppliers only, summary fields only (no PII, no inventory detail).
        const search = typeof body.search === 'string' ? body.search.trim().slice(0, 100) : '';
        const { data: rows, error } = await userClient.rpc('new_supplier_directory', { p_search: search });
        if (error) throw rpcError(error);
        return json(200, { ok: true, fpos: (Array.isArray(rows) ? rows : []).map((r: any) => mapSupplierDirectoryRow(r)) });
      }

      case 'supplier_inbox': {
        // Everything is read under the caller's RLS. A manufacturer caller simply receives no supplier-side rows.
        const [notifRes, reqRes, quoRes] = await Promise.all([
          userClient
            .from('notifications')
            .select('id, role, icon, title, body, created_at, target_route, unread')
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(100),
          userClient
            .from('new_manufacturer_requirements')
            .select(REQUIREMENT_COLUMNS_FULL)
            .eq('supplier_user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(200),
          userClient
            .from('new_business_chat_quotations')
            .select('*')
            .eq('supplier_user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(200),
        ]);
        if (notifRes.error) throw rpcError(notifRes.error);
        if (reqRes.error) throw rpcError(reqRes.error);
        if (quoRes.error) throw rpcError(quoRes.error);

        const quotes = quoRes.data ?? [];
        const convIds = [...new Set(quotes.map((q: any) => String(q.conversation_id)))];
        const names = new Map<string, { manufacturerName: string; supplierName: string }>();
        if (convIds.length > 0) {
          const { data: convs, error: convErr } = await userClient
            .from('new_business_conversations')
            .select('id, manufacturer_name, supplier_name')
            .in('id', convIds);
          if (convErr) throw rpcError(convErr);
          for (const c of convs ?? []) {
            names.set(String(c.id), { manufacturerName: c.manufacturer_name, supplierName: c.supplier_name });
          }
        }

        return json(200, {
          ok: true,
          notifications: (notifRes.data ?? []).map((n: any) => mapNotificationRow(n)),
          recipients: (reqRes.data ?? []).map((r: any) => mapRequirementToRecipient(r)),
          quotes: quotes.map((q: any) => mapQuotationToQuote(q, names.get(String(q.conversation_id)) ?? {})),
          // procurementNotifications is intentionally omitted: no procurement-event rows exist in public.notifications.
        });
      }

      case 'respond_request': {
        // Accept / decline a manufacturer requirement. Quoting a price is not implemented here.
        const id = body.recipientId;
        if (!isUuid(id)) throw new HttpError(400, 'recipientId must be a valid UUID.');
        const decision = String(body.decision ?? '').toUpperCase(); // body.action is the router field, never the decision
        if (decision === 'QUOTE') {
          throw new HttpError(501, 'Quoting a price for a requirement is not implemented yet.', { code: 'NOT_IMPLEMENTED', action: 'QUOTE' });
        }
        if (decision !== 'ACCEPT' && decision !== 'DECLINE') throw new HttpError(400, 'decision must be ACCEPT or DECLINE.');
        const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
        // The database enforces that only the requirement's supplier may respond and only from valid states.
        await callRpc(userClient, 'new_confirm_requirement_and_reserve_stock', {
          p_requirement_id: id,
          p_action: decision === 'ACCEPT' ? 'confirm' : 'reject',
          p_supplier_note: note,
        });
        const { data: row, error } = await userClient
          .from('new_manufacturer_requirements')
          .select(REQUIREMENT_COLUMNS_FULL)
          .eq('id', id)
          .maybeSingle();
        if (error) throw rpcError(error);
        if (!row) throw new HttpError(404, 'Requirement not found.');
        return json(200, { ok: true, quote: mapRequirementToQuote(row) });
      }

      case 'dispatch_request':
      case 'mark_viewed':
      case 'listing_respond': {
        // No equivalent operation exists in the new_* schema yet. Reported explicitly, never as success.
        throw new HttpError(501, `The ${action} operation is not implemented yet.`, { code: 'NOT_IMPLEMENTED', action });
      }

    }
  } catch (err) {
    return handleError(err);
  }
});
