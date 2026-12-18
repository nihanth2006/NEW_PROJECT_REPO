// PicklePro · new-stock-availability Edge Function
// Public catalogue availability (anon allowed, read-only) + authenticated restock-alert subscriptions and
// manufacturer stock/availability updates. Availability is DERIVED in PostgreSQL from new_product_inventory
// (finished jars per size) and the manual out-of-stock flag; restock alerts are fired by a DB trigger only on
// a real unavailable -> available change, never by this function directly.
import {
  HttpError,
  callRpc,
  getAdminClient,
  handleError,
  json,
  preflight,
  readBody,
  requireUser,
} from '../_shared/newEdgeCommon.ts';

const authenticateRequestUser = requireUser;

function summarize(row: any, mapped: Set<string>, subscriberCounts: Map<string, number>) {
  const manual = Boolean(row.manual_out_of_stock);
  const isAvailable = Boolean(row.is_available) && !manual && row.is_active !== false;
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    subtitle: String(row.subtitle ?? ''),
    category: String(row.category ?? ''),
    price: Number(row.price ?? 0),
    weightLabel: String(row.weight_label ?? ''),
    image: String(row.image ?? ''),
    isAvailable,
    manualOutOfStock: manual,
    availabilityReason: isAvailable ? 'AVAILABLE' : manual ? 'MANUAL_OUT_OF_STOCK' : 'STOCK_ZERO',
    hasTrackedFinishedLots: mapped.has(String(row.id)),
    saleableFinishedJars: Number(row.available_jars ?? 0),
    sizeStock: row.size_stock ?? {},
    subscriberCount: subscriberCounts.get(String(row.id)) ?? 0,
    availabilityUpdatedAt: row.availability_updated_at ?? null,
  };
}

async function loadSummaries(admin: ReturnType<typeof getAdminClient>, ids?: string[]) {
  let q = admin.from('customer_products')
    .select('id,name,subtitle,category,price,weight_label,image,is_active,is_available,manual_out_of_stock,available_jars,size_stock,availability_updated_at,display_order')
    .eq('is_active', true)
    .order('display_order', { ascending: true });
  if (ids) q = q.in('id', ids);
  const { data, error } = await q;
  if (error) throw new HttpError(500, 'Unable to load products.');
  const productIds = (data ?? []).map((r) => r.id);
  const [mapRes, subRes] = await Promise.all([
    admin.from('new_product_manufacturer_map').select('product_id').in('product_id', productIds),
    admin.from('new_customer_stock_notifications').select('product_id').eq('status', 'SUBSCRIBED').in('product_id', productIds),
  ]);
  const mapped = new Set((mapRes.data ?? []).map((r) => String(r.product_id)));
  const counts = new Map<string, number>();
  for (const s of subRes.data ?? []) counts.set(String(s.product_id), (counts.get(String(s.product_id)) ?? 0) + 1);
  return (data ?? []).map((r) => summarize(r, mapped, counts));
}

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;
  try {
    const body = await readBody(req);
    const action = String(body.action ?? '');
    const admin = getAdminClient();

    if (action === "products") {
      // Public: aggregate availability only (no subscriber identities, no manufacturer ids).
      return json(200, { ok: true, products: await loadSummaries(admin) });
    }

    if (action === "validate_cart") {
      const items: any[] = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
      const ids = new Set<string>(items.map((i) => String(i?.productId ?? '')).filter(Boolean));
      const { data: comboRows } = await admin.from('new_combo_offer_items').select('combo_id,product_id').in('combo_id', [...ids]);
      for (const c of comboRows ?? []) ids.add(String(c.product_id));
      const { data: combos } = await admin.from('new_combo_offers').select('id,title,is_active').in('id', [...ids]);
      const products = await loadSummaries(admin, [...ids]);
      // Combos are not catalogue rows: report them as available only when active AND every component is available.
      for (const combo of combos ?? []) {
        const parts = (comboRows ?? []).filter((c) => c.combo_id === combo.id).map((c) => products.find((p) => p.id === c.product_id));
        const ok = combo.is_active && parts.length > 0 && parts.every((p) => p?.isAvailable);
        products.push({
          id: combo.id, name: combo.title, subtitle: 'Combo', category: 'Combo', price: 0, weightLabel: '', image: '',
          isAvailable: ok, manualOutOfStock: false, availabilityReason: ok ? 'AVAILABLE' : 'STOCK_ZERO',
          hasTrackedFinishedLots: false, saleableFinishedJars: 0, sizeStock: {}, subscriberCount: 0, availabilityUpdatedAt: null,
        });
      }
      return json(200, { ok: true, products });
    }

    if (action === "customer_subscriptions") {
      const { user, userClient } = await authenticateRequestUser(req);
      const { data, error } = await userClient.from('new_customer_stock_notifications').select('*')
        .eq('user_id', user.id).neq('status', 'UNSUBSCRIBED').order('created_at', { ascending: false });
      if (error) throw new HttpError(500, 'Unable to load your restock alerts.');
      const ids = (data ?? []).map((s) => s.product_id);
      const { data: prods } = ids.length
        ? await admin.from('customer_products').select('id,name,price,weight_label,image,is_available,manual_out_of_stock').in('id', ids)
        : { data: [] as any[] };
      const byId = new Map((prods ?? []).map((p) => [String(p.id), p]));
      const { data: events } = await admin.from('new_restock_alert_events').select('product_id,created_at')
        .eq('user_id', user.id).order('created_at', { ascending: false }).limit(200);
      return json(200, {
        ok: true,
        subscriptions: (data ?? []).map((s) => {
          const p = byId.get(String(s.product_id));
          return {
            id: s.id, userId: s.user_id, productId: s.product_id, status: s.status,
            createdAt: s.created_at, updatedAt: s.updated_at, notifiedAt: s.notified_at ?? null,
            productName: p?.name ?? s.product_id, productPrice: Number(p?.price ?? 0), productWeight: p?.weight_label ?? '',
            productImage: p?.image ?? '', productIsAvailable: Boolean(p?.is_available) && !p?.manual_out_of_stock,
          };
        }),
        history: events ?? [],
      });
    }

    if (action === "notify_me_subscribe") {
      const { userClient } = await authenticateRequestUser(req);
      const result = await callRpc(userClient, 'new_stock_subscribe', { p_product_id: String(body.productId ?? ''), p_subscribe: true });
      return json(200, {
        ...result,
        message: result.alreadySubscribed ? 'You are already subscribed to restock alerts for this pickle.' : "We'll notify you when this pickle is back in stock.",
      });
    }

    if (action === "notify_me_unsubscribe") {
      const { userClient } = await authenticateRequestUser(req);
      const result = await callRpc(userClient, 'new_stock_subscribe', { p_product_id: String(body.productId ?? ''), p_subscribe: false });
      return json(200, result);
    }

    if (action === "manufacturer_products") {
      const { user } = await authenticateRequestUser(req);
      const { data: map } = await admin.from('new_product_manufacturer_map').select('product_id').eq('manufacturer_id', user.id);
      const ids = (map ?? []).map((m) => m.product_id);
      const products = ids.length ? await loadSummaries(admin, ids) : [];
      const { data: inv } = ids.length
        ? await admin.from('new_product_inventory').select('product_id,size_label,available_jars,reserved_jars,updated_at').eq('manufacturer_id', user.id).in('product_id', ids)
        : { data: [] as any[] };
      return json(200, { ok: true, products, inventory: inv ?? [] });
    }

    if (action === "manufacturer_set_stock") {
      const { userClient } = await authenticateRequestUser(req);
      const result = await callRpc(userClient, 'new_manufacturer_set_stock', {
        p_product_id: String(body.productId ?? ''), p_size_label: String(body.sizeLabel ?? ''), p_available_jars: Number(body.availableJars),
      });
      return json(200, { ok: true, ...result });
    }

    if (action === "manufacturer_update") {
      const { userClient } = await authenticateRequestUser(req);
      const productId = String(body.productId ?? '');
      const wantAvailable = Boolean(body.isAvailable);
      const since = new Date().toISOString();
      if (wantAvailable) {
        const { data: p } = await admin.from('customer_products').select('available_jars').eq('id', productId).maybeSingle();
        if (!p) throw new HttpError(404, 'Product not found.');
        if (Number(p.available_jars ?? 0) <= 0) {
          throw new HttpError(409, 'Add finished stock (jars per size) before marking this pickle Available.');
        }
      }
      await callRpc(userClient, 'new_manufacturer_set_manual_availability', { p_product_id: productId, p_is_available: wantAvailable });
      const { count } = await admin.from('new_restock_alert_events').select('id', { count: 'exact', head: true })
        .eq('product_id', productId).gte('created_at', since);
      const notifiedCount = Number(count ?? 0);
      return json(200, {
        ok: true,
        notifiedCount,
        message: wantAvailable
          ? `Marked Available.${notifiedCount > 0 ? ` ${notifiedCount} customer(s) notified.` : ''}`
          : 'Marked Out of Stock. Customers can no longer purchase it.',
      });
    }

    throw new HttpError(400, 'Unknown action.');
  } catch (err) {
    return handleError(err);
  }
});
