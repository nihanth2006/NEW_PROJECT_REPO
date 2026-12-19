// PicklePro · new-supplier-hub (Supabase Edge Function, Deno)
// Supabase is the only backend. Every read/write runs with the CALLER's JWT (RLS applies, auth.uid() is the owner).
// The service-role client is used only to confirm role/approval; it never reads or writes business rows.
// Stock changes go through the database functions (new_adjust_ingredient_stock, new_confirm_requirement_and_reserve_stock),
// which enforce ownership and reject over-reservation (INSUFFICIENT_STOCK).
import { HttpError, getAdminClient, handleError, hasRole, json, preflight, readBody, requireUser } from '../_shared/newEdgeCommon.ts';

const SUPPLIER_ACTIONS = new Set(['supplier_dashboard','list_godowns','create_godown','update_godown','create_ingredient','update_ingredient','adjust_stock','delete_ingredient','respond_requirement']);
const MANUFACTURER_ACTIONS = new Set(['marketplace','get_listing','manufacturer_requirements','submit_requirement']);
const STOCK_STATUSES = ['Available','Reserved','Sold Out'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_KG = 10_000_000;

function isMissingTableError(err: any): boolean {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return code === '42P01' || code === 'PGRST205' || msg.includes('could not find the table');
}

function sanitizeImages(raw: unknown): any[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item: any) => {
      if (typeof item === 'string') {
        return { path: item, url: item };
      }
      if (item && typeof item === 'object' && typeof item.url === 'string') {
        return {
          path: String(item.path || item.url),
          url: String(item.url),
          name: item.name ? String(item.name) : undefined,
        };
      }
      return null;
    })
    .filter((x: any) => Boolean(x));
}

function mapDbGodown(
  row: any,
  stats?: { count: number; available: number; reserved: number }
) {
  return {
    id: String(row.id),
    supplierUserId: String(row.supplier_user_id),
    godownName: String(row.godown_name ?? ''),
    address: String(row.address ?? row.address_line ?? ''),
    city: String(row.city ?? ''),
    state: String(row.state ?? ''),
    postalCode: String(row.postal_code ?? row.pincode ?? ''),
    isActive: row.is_active !== false,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
    ingredientsCount: stats?.count ?? 0,
    totalAvailableKg: stats?.available ?? 0,
    totalReservedKg: stats?.reserved ?? 0,
  };
}

function mapDbIngredient(row: any) {
  const avail = Number(row.available_quantity_kg ?? 0);
  const resv = Number(row.reserved_quantity_kg ?? 0);
  const rawStatus = String(row.stock_status ?? '');
  const stockStatus =
    rawStatus === 'Reserved' || rawStatus === 'Sold Out' || rawStatus === 'Available'
      ? rawStatus
      : avail <= 0
        ? resv > 0
          ? 'Reserved'
          : 'Sold Out'
        : 'Available';

  return {
    id: String(row.id),
    supplierUserId: String(row.supplier_user_id),
    godownId: String(row.godown_id ?? ''),
    supplierBusinessName: String(row.supplier_business_name || 'Verified Supplier'),
    ingredientName: String(row.ingredient_name ?? ''),
    ingredientCategory: String(row.ingredient_category ?? 'Spices & Chillies'),
    totalQuantityKg: Number(row.total_quantity_kg ?? avail),
    availableQuantityKg: avail,
    reservedQuantityKg: resv,
    soldQuantityKg: Number(row.sold_quantity_kg ?? 0),
    qualityGrade: String(row.quality_grade ?? 'Grade A'),
    customQualitySpecs: String(row.custom_quality_specs ?? ''),
    pricePerKg: row.price_per_kg != null ? Number(row.price_per_kg) : null,
    availableFromDate: String(row.available_from_date ?? new Date().toISOString().slice(0, 10)),
    godownName: String(row.godown_name ?? ''),
    godownAddress: String(row.godown_address ?? ''),
    city: String(row.city ?? ''),
    state: String(row.state ?? ''),
    postalCode: String(row.postal_code ?? ''),
    description: String(row.description ?? ''),
    imageUrls: sanitizeImages(row.image_urls ?? row.images),
    stockStatus,
    isActive: row.is_active !== false,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
  };
}

function mapDbStockLog(row: any) {
  return {
    id: String(row.id),
    ingredientId: String(row.ingredient_id),
    supplierUserId: String(row.supplier_user_id),
    actorUserId: row.actor_user_id ? String(row.actor_user_id) : null,
    changeType: String(row.change_type ?? 'EDITED'),
    deltaKg: Number(row.delta_kg ?? 0),
    previousAvailableKg: Number(row.previous_available_kg ?? 0),
    newAvailableKg: Number(row.new_available_kg ?? 0),
    previousReservedKg: Number(row.previous_reserved_kg ?? 0),
    newReservedKg: Number(row.new_reserved_kg ?? 0),
    referenceRequirementId: row.reference_requirement_id ? String(row.reference_requirement_id) : null,
    note: String(row.note ?? ''),
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapDbRequirement(row: any) {
  return {
    id: String(row.id),
    manufacturerUserId: String(row.manufacturer_user_id),
    manufacturerBusinessName: String(row.manufacturer_business_name || 'Manufacturer Partner'),
    supplierUserId: String(row.supplier_user_id),
    ingredientListingId: String(row.ingredient_listing_id),
    ingredientName: String(row.ingredient_name ?? ''),
    requiredQuantityKg: Number(row.required_quantity_kg ?? 0),
    requiredQualityGrade: String(row.required_quality_grade ?? ''),
    desiredPurchaseDate: String(row.desired_purchase_date ?? ''),
    desiredDeliveryDate: String(row.desired_delivery_date ?? ''),
    manufacturerDeliveryLocation: String(row.manufacturer_delivery_location ?? ''),
    additionalRequirements: String(row.additional_requirements ?? ''),
    godownName: String(row.godown_name ?? ''),
    supplierCity: String(row.supplier_city ?? ''),
    supplierState: String(row.supplier_state ?? ''),
    status: String(row.status || 'pending'),
    supplierResponseNote: String(row.supplier_response_note ?? ''),
    stockReservedAt: row.stock_reserved_at ? String(row.stock_reserved_at) : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
    supplierBusinessName: row.supplier_business_name ? String(row.supplier_business_name) : undefined,
  };
}


function str(v: unknown, max = 500): string { return String(v ?? '').trim().slice(0, max); }
function uuid(v: unknown, label: string): string {
  const s = String(v ?? '');
  if (!UUID_RE.test(s)) throw new HttpError(400, `${label} is invalid.`);
  return s;
}
function qty(v: unknown, label: string): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n) || n < 0 || n > MAX_KG) throw new HttpError(400, `${label} must be between 0 and ${MAX_KG} kg.`);
  return Math.round(n * 1000) / 1000;
}
function statusFor(payload: any, q: number): string {
  if (STOCK_STATUSES.includes(payload.stockStatus)) return payload.stockStatus;
  return q <= 0 ? 'Sold Out' : 'Available';
}
function dbError(error: any, fallback: string): HttpError {
  const msg = String(error?.message || fallback);
  if (/insufficient/i.test(msg)) return new HttpError(409, msg, { code: 'INSUFFICIENT_STOCK' });
  if (error?.code === '42501') return new HttpError(403, msg);
  if (error?.code === 'P0002') return new HttpError(404, msg);
  if (error?.code === '23505') return new HttpError(409, msg);
  if (isMissingTableError(error)) return new HttpError(503, 'Supplier Hub schema is not provisioned.');
  return new HttpError(400, msg);
}

async function isAuthorizedSupplierOrAdmin(admin: any, userId: string): Promise<boolean> {
  if (await hasRole(admin, userId, ['verification_admin', 'super_admin'])) return true;
  const { data, error } = await admin.rpc('new_mfg_supplier_info', { p_user_id: userId });
  if (error) throw new HttpError(500, 'Unexpected server error.');
  const row = Array.isArray(data) ? data[0] : data;
  return Boolean(row?.approved);
}
async function isAuthorizedManufacturerOrAdmin(admin: any, userId: string): Promise<boolean> {
  if (await hasRole(admin, userId, ['verification_admin', 'super_admin'])) return true;
  const { data } = await admin.from('manufacturer_profiles').select('status').eq('id', userId).maybeSingle();
  return String(data?.status ?? '') === 'APPROVED';
}

function statsMap(rows: any[]) {
  const m = new Map<string, { count: number; available: number; reserved: number }>();
  for (const ing of rows) {
    const gid = String(ing.godown_id ?? '');
    const p = m.get(gid) ?? { count: 0, available: 0, reserved: 0 };
    p.count += 1; p.available += Number(ing.available_quantity_kg ?? 0); p.reserved += Number(ing.reserved_quantity_kg ?? 0);
    m.set(gid, p);
  }
  return m;
}

/** Resolves the caller's own godown. Never accepts another supplier's godown id. */
async function resolveGodown(db: any, userId: string, p: any): Promise<any> {
  if (p.godownId) {
    const { data } = await db.from('new_supplier_godowns').select('*').eq('id', uuid(p.godownId, 'Godown')).eq('supplier_user_id', userId).maybeSingle();
    if (!data) throw new HttpError(404, 'Target godown not found for your supplier account.');
    return data;
  }
  const name = str(p.godownName, 120), city = str(p.city, 80);
  if (!name || !city) throw new HttpError(400, 'Godown name and city are required.');
  const { data: own, error } = await db.from('new_supplier_godowns').select('*').eq('supplier_user_id', userId);
  if (error) throw dbError(error, 'Unable to verify godown.');
  const hit = (own ?? []).find((g: any) => String(g.godown_name ?? '').trim().toLowerCase() === name.toLowerCase() && String(g.city ?? '').trim().toLowerCase() === city.toLowerCase());
  if (hit) return hit;
  const { data: created, error: insErr } = await db.from('new_supplier_godowns').insert({
    supplier_user_id: userId, godown_name: name, address: str(p.godownAddress ?? p.address, 300), city,
    state: str(p.state, 80), postal_code: str(p.postalCode, 12), is_active: true,
  }).select('*').single();
  if (insErr || !created) throw dbError(insErr, 'Unable to create godown.');
  return created;
}

function listingFields(p: any, g: any, q: number, status: string) {
  const price = p.pricePerKg != null && Number(p.pricePerKg) > 0 ? Number(p.pricePerKg) : null;
  if (price != null && price > 1_000_000) throw new HttpError(400, 'Price per kg is out of range.');
  const name = str(p.ingredientName, 120);
  if (!name) throw new HttpError(400, 'Ingredient name is required.');
  return {
    godown_id: g.id, ingredient_name: name,
    ingredient_category: str(p.ingredientCategory || 'Spices & Chillies', 80),
    available_quantity_kg: status === 'Sold Out' ? 0 : q,
    quality_grade: str(p.qualityGrade || 'Grade A', 60), custom_quality_specs: str(p.customQualitySpecs, 1000),
    price_per_kg: price,
    available_from_date: str(p.availableFromDate || new Date().toISOString().slice(0, 10), 10),
    godown_name: g.godown_name, godown_address: g.address, city: g.city, state: g.state, postal_code: g.postal_code,
    description: str(p.description, 2000), image_urls: sanitizeImages(p.imageUrls).slice(0, 8), stock_status: status,
  };
}

Deno.serve(async (req) => {
  const pf = preflight(req);
  if (pf) return pf;
  try {
    if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
    const { user, userClient: db } = await requireUser(req);
    const p = await readBody(req);
    const action = String(p.action ?? '');
    const isSupplierAction = SUPPLIER_ACTIONS.has(action);
    if (!isSupplierAction && !MANUFACTURER_ACTIONS.has(action)) throw new HttpError(400, 'Unknown Supplier Hub action.');
    const admin = getAdminClient();
    if (isSupplierAction) {
      if (!(await isAuthorizedSupplierOrAdmin(admin, user.id))) throw new HttpError(403, 'Supplier access required.');
    } else if (!(await isAuthorizedManufacturerOrAdmin(admin, user.id))) {
      throw new HttpError(403, 'Approved manufacturer access required.');
    }
    const userId = user.id;

    if (action === 'supplier_dashboard') {
      const [g, i, r, l] = await Promise.all([
        db.from('new_supplier_godowns').select('*').eq('supplier_user_id', userId).order('created_at', { ascending: false }),
        db.from('new_supplier_ingredients').select('*').eq('supplier_user_id', userId).order('updated_at', { ascending: false }),
        db.from('new_manufacturer_requirements').select('*').eq('supplier_user_id', userId).order('created_at', { ascending: false }),
        db.from('new_ingredient_stock_logs').select('*').eq('supplier_user_id', userId).order('created_at', { ascending: false }).limit(50),
      ]);
      if (g.error) throw dbError(g.error, 'Unable to load godowns.');
      const stats = statsMap(i.data ?? []);
      const godowns = (g.data ?? []).map((x: any) => mapDbGodown(x, stats.get(String(x.id))));
      const ingredients = (i.data ?? []).map(mapDbIngredient);
      const requirements = (r.data ?? []).map(mapDbRequirement);
      const active = ingredients.filter((x: any) => x.isActive);
      const metrics = {
        activeListingsCount: active.length,
        totalAvailableKg: Math.round(active.reduce((s: number, x: any) => s + x.availableQuantityKg, 0) * 100) / 100,
        distinctIngredientsCount: new Set(active.map((x: any) => x.ingredientName.trim().toLowerCase())).size,
        reservedStockKg: Math.round(ingredients.reduce((s: number, x: any) => s + x.reservedQuantityKg, 0) * 100) / 100,
        soldOutCount: ingredients.filter((x: any) => x.stockStatus === 'Sold Out' || x.availableQuantityKg <= 0).length,
        incomingEnquiriesCount: requirements.filter((x: any) => x.status === 'pending' || x.status === 'in_discussion').length,
        activeGodownsCount: godowns.filter((x: any) => x.isActive).length,
      };
      return json(200, { ok: true, metrics, godowns, ingredients, requirements, stockLogs: (l.data ?? []).map(mapDbStockLog) });
    }

    if (action === 'list_godowns') {
      const [g, i] = await Promise.all([
        db.from('new_supplier_godowns').select('*').eq('supplier_user_id', userId).order('created_at', { ascending: false }),
        db.from('new_supplier_ingredients').select('godown_id, available_quantity_kg, reserved_quantity_kg').eq('supplier_user_id', userId),
      ]);
      if (g.error) throw dbError(g.error, 'Unable to load godowns.');
      const stats = statsMap(i.data ?? []);
      return json(200, { ok: true, godowns: (g.data ?? []).map((x: any) => mapDbGodown(x, stats.get(String(x.id)))) });
    }

    if (action === 'create_godown') {
      const g = await resolveGodown(db, userId, { godownName: p.godownName, godownAddress: p.address, city: p.city, state: p.state, postalCode: p.postalCode });
      return json(200, { ok: true, godown: mapDbGodown(g) });
    }

    if (action === 'update_godown') {
      // No database function exists for this; ownership is enforced by RLS (godowns_owner_all) plus an explicit owner filter.
      const godownId = uuid(p.godownId, 'Godown');
      const name = str(p.godownName, 120), city = str(p.city, 80);
      if (!name || !city) throw new HttpError(400, 'Godown name and city are required.');
      const patch = { godown_name: name, address: str(p.address, 300), city, state: str(p.state, 80), postal_code: str(p.postalCode, 12) };
      const { data: g, error: gErr } = await db.from('new_supplier_godowns').update(patch)
        .eq('id', godownId).eq('supplier_user_id', userId).select('*').maybeSingle();
      if (gErr) throw dbError(gErr, 'Unable to update godown.');
      if (!g) throw new HttpError(404, 'Target godown not found for your supplier account.');
      // Keep the denormalised address fields on this supplier's own listings in step.
      const { error: sErr } = await db.from('new_supplier_ingredients')
        .update({ godown_name: g.godown_name, godown_address: g.address, city: g.city, state: g.state, postal_code: g.postal_code })
        .eq('godown_id', g.id).eq('supplier_user_id', userId);
      if (sErr) throw dbError(sErr, 'Godown saved but listings could not be updated.');
      return json(200, { ok: true, godown: mapDbGodown(g) });
    }

    if (action === 'create_ingredient' || action === 'update_ingredient') {
      const g = await resolveGodown(db, userId, p);
      const q = qty(p.availableQuantityKg, 'Quantity');
      const status = statusFor(p, q);
      const fields = listingFields(p, g, q, status);
      if (action === 'create_ingredient') {
        const [sp, cp] = await Promise.all([
          db.from('supplier_profiles').select('company_name').eq('id', userId).maybeSingle(),
          db.from('customer_profiles').select('full_name').eq('id', userId).maybeSingle(),
        ]);
        const meta: any = user.user_metadata ?? {};
        const business = str(sp.data?.company_name || meta.company_name || meta.business_name || cp.data?.full_name || meta.full_name || user.email?.split('@')[0] || 'Verified Supplier', 120);
        const { data: created, error } = await db.from('new_supplier_ingredients').insert({
          ...fields, supplier_user_id: userId, supplier_business_name: business,
          total_quantity_kg: q, reserved_quantity_kg: 0, sold_quantity_kg: 0, is_active: true,
        }).select('*').single();
        if (error || !created) throw dbError(error, 'Unable to publish raw ingredient.');
        await db.from('new_ingredient_stock_logs').insert({
          ingredient_id: created.id, supplier_user_id: userId, actor_user_id: userId, change_type: 'CREATED',
          delta_kg: Number(created.available_quantity_kg ?? 0), previous_available_kg: 0, new_available_kg: Number(created.available_quantity_kg ?? 0),
          previous_reserved_kg: 0, new_reserved_kg: 0, note: 'Published raw ingredient listing',
        });
        return json(200, { ok: true, ingredient: mapDbIngredient(created) });
      }
      const { data: updated, error } = await db.from('new_supplier_ingredients').update(fields)
        .eq('id', uuid(p.ingredientId, 'Ingredient')).eq('supplier_user_id', userId).select('*').single();
      if (error || !updated) throw dbError(error, 'Unable to update ingredient listing.');
      return json(200, { ok: true, ingredient: mapDbIngredient(updated) });
    }

    if (action === 'adjust_stock') {
      const { data, error } = await db.rpc('new_adjust_ingredient_stock', {
        p_ingredient_id: uuid(p.ingredientId, 'Ingredient'),
        p_new_available_kg: p.availableQuantityKg != null ? qty(p.availableQuantityKg, 'Quantity') : null,
        p_stock_status: STOCK_STATUSES.includes(p.stockStatus) ? p.stockStatus : null,
        p_is_active: typeof p.isActive === 'boolean' ? p.isActive : null,
        p_note: str(p.note, 500),
      });
      if (error || !data) throw dbError(error, 'Unable to adjust stock.');
      return json(200, { ok: true, ingredient: mapDbIngredient(data) });
    }

    if (action === 'delete_ingredient') {
      const id = uuid(p.ingredientId, 'Ingredient');
      const { error } = await db.rpc('new_delete_supplier_ingredient', { p_ingredient_id: id });
      if (error) throw dbError(error, 'Unable to delete listing.');
      return json(200, { ok: true, deletedId: id });
    }

    if (action === 'respond_requirement') {
      const decision = str(p.decision, 20);
      const { data, error } = await db.rpc('new_confirm_requirement_and_reserve_stock', {
        p_requirement_id: uuid(p.requirementId, 'Requirement'), p_action: decision, p_supplier_note: str(p.note, 1000),
      });
      if (error || !data) throw dbError(error, 'Unable to update requirement.');
      return json(200, {
        ok: true,
        requirement: data.requirement ? mapDbRequirement(data.requirement) : undefined,
        ingredient: data.ingredient ? mapDbIngredient(data.ingredient) : undefined,
      });
    }

    if (action === 'marketplace') {
      const { data, error } = await db.from('new_supplier_ingredients').select('*').eq('is_active', true).order('created_at', { ascending: false });
      if (error) throw dbError(error, 'Unable to load marketplace.');
      const all = (data ?? []).map(mapDbIngredient);
      const uniq = (k: string) => Array.from(new Set(all.map((x: any) => x[k]).filter(Boolean))).sort();
      const q = str(p.search, 100).toLowerCase();
      const eq = (a: string, b: unknown) => a.toLowerCase() === String(b).toLowerCase();
      let out = all.filter((x: any) => {
        if (!p.includeSoldOut && (x.stockStatus === 'Sold Out' || x.availableQuantityKg <= 0)) return false;
        if (p.category && !eq(x.ingredientCategory, p.category)) return false;
        if (p.qualityGrade && !eq(x.qualityGrade, p.qualityGrade)) return false;
        if (p.city && !eq(x.city, p.city)) return false;
        if (p.state && !eq(x.state, p.state)) return false;
        if (p.minAvailableKg && x.availableQuantityKg < Number(p.minAvailableKg)) return false;
        if (p.maxPricePerKg && x.pricePerKg != null && x.pricePerKg > Number(p.maxPricePerKg)) return false;
        if (q && !`${x.ingredientName} ${x.ingredientCategory} ${x.city} ${x.state} ${x.godownName} ${x.supplierBusinessName}`.toLowerCase().includes(q)) return false;
        return true;
      });
      if (p.sortBy === 'lowest_price') out = out.sort((a: any, b: any) => (a.pricePerKg ?? Number.MAX_SAFE_INTEGER) - (b.pricePerKg ?? Number.MAX_SAFE_INTEGER));
      else if (p.sortBy === 'highest_stock') out = out.sort((a: any, b: any) => b.availableQuantityKg - a.availableQuantityKg);
      return json(200, { ok: true, listings: out, facets: { cities: uniq('city'), states: uniq('state'), categories: uniq('ingredientCategory') } });
    }

    if (action === 'get_listing') {
      const { data, error } = await db.from('new_supplier_ingredients').select('*').eq('id', uuid(p.listingId, 'Listing')).maybeSingle();
      if (error || !data) throw new HttpError(404, 'Listing not found.');
      return json(200, { ok: true, listing: mapDbIngredient(data) });
    }

    if (action === 'manufacturer_requirements') {
      const { data, error } = await db.from('new_manufacturer_requirements').select('*').eq('manufacturer_user_id', userId).order('created_at', { ascending: false });
      if (error) throw dbError(error, 'Unable to load requirements.');
      return json(200, { ok: true, requirements: (data ?? []).map(mapDbRequirement) });
    }

    // submit_requirement
    const { data: listing, error: lErr } = await db.from('new_supplier_ingredients').select('*').eq('id', uuid(p.ingredientListingId, 'Listing')).single();
    if (lErr || !listing) throw new HttpError(404, 'Selected ingredient listing not found.');
    const ing = listing;
    const supplierUserId = String(ing.supplier_user_id);
    const reqKg = Number(p.requiredQuantityKg);
    if (!Number.isFinite(reqKg) || reqKg <= 0 || reqKg > MAX_KG) throw new HttpError(400, 'Required quantity must be greater than 0.');
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRe.test(String(p.desiredPurchaseDate ?? '')) || !dateRe.test(String(p.desiredDeliveryDate ?? ''))) throw new HttpError(400, 'Valid purchase and delivery dates are required.');
    const { data: mp } = await db.from('manufacturer_profiles').select('company_name').eq('id', userId).maybeSingle();
    const { data: created, error: insErr } = await db.from('new_manufacturer_requirements').insert({
      manufacturer_user_id: userId,
      manufacturer_business_name: str(mp?.company_name || (user.user_metadata as any)?.company_name || 'Manufacturer Partner', 120),
      supplier_user_id: supplierUserId, ingredient_listing_id: listing.id, ingredient_name: listing.ingredient_name,
      required_quantity_kg: reqKg, required_quality_grade: str(p.requiredQualityGrade || listing.quality_grade, 60),
      desired_purchase_date: p.desiredPurchaseDate, desired_delivery_date: p.desiredDeliveryDate,
      manufacturer_delivery_location: str(p.manufacturerDeliveryLocation, 300), additional_requirements: str(p.additionalRequirements, 1000),
      godown_name: listing.godown_name, supplier_city: listing.city, supplier_state: listing.state, status: 'pending',
    }).select('*').single();
    if (insErr || !created) throw dbError(insErr, 'Unable to submit requirement.');
    return json(200, { ok: true, requirement: mapDbRequirement(created) });
  } catch (err) {
    return handleError(err);
  }
});
