-- PicklePro Customer Module — Migration 02b: admin-only catalogue import RPC.
-- Lets a platform admin upsert catalogue rows (categories, products, images, combos, promo codes)
-- over the API with their own session. Derived stock columns are never accepted from the payload.
-- Customer-module admin/ops audit log (separate from the Phase 1 role-admin audit table)
create table if not exists public.new_customer_admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid,
  action text not null,
  target_type text not null default '',
  target_id text not null default '',
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.new_customer_admin_audit_logs enable row level security;
grant select on public.new_customer_admin_audit_logs to authenticated;
drop policy if exists new_cust_audit_admin_read on public.new_customer_admin_audit_logs;
create policy new_cust_audit_admin_read on public.new_customer_admin_audit_logs for select to authenticated using (public.is_admin());

create or replace function public.new_admin_import_catalog(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_counts jsonb := '{}'::jsonb;
  n integer;
begin
  if not public.is_admin() then raise exception 'Admin only' using errcode = '42501'; end if;

  insert into categories (id, name, slug, description, display_order)
  select id, name, slug, coalesce(description,''), coalesce(display_order,0)
    from jsonb_populate_recordset(null::categories, coalesce(p_payload->'categories','[]'))
  on conflict (id) do update set name = excluded.name, slug = excluded.slug,
    description = excluded.description, display_order = excluded.display_order;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('categories', n);

  insert into customer_products (id, name, subtitle, category, category_id, spice_level, tangy_level, price,
    weight_label, maker, origin, fssai, image, description, ingredients, storage, allergens, traceability,
    sizes, taste_attributes, display_order)
  select id, name, coalesce(subtitle,''), category, category_id, spice_level, tangy_level, price,
    coalesce(weight_label,'500 g'), coalesce(maker,''), coalesce(origin,''), coalesce(fssai,''), coalesce(image,''),
    coalesce(description,''), coalesce(ingredients,''), coalesce(storage,''), coalesce(allergens,''),
    coalesce(traceability,''), coalesce(sizes,'[]'), taste_attributes, coalesce(display_order,0)
    from jsonb_populate_recordset(null::customer_products, coalesce(p_payload->'products','[]'))
  on conflict (id) do update set name = excluded.name, subtitle = excluded.subtitle, category = excluded.category,
    category_id = excluded.category_id, spice_level = excluded.spice_level, tangy_level = excluded.tangy_level,
    price = excluded.price, weight_label = excluded.weight_label, origin = excluded.origin, image = excluded.image,
    description = excluded.description, ingredients = excluded.ingredients, storage = excluded.storage,
    allergens = excluded.allergens, sizes = excluded.sizes, taste_attributes = excluded.taste_attributes,
    display_order = excluded.display_order, updated_at = now();
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('products', n);

  insert into product_images (id, product_id, image_url, storage_path, label, sort_order, is_primary)
  select id, product_id, image_url, storage_path, coalesce(label,''), coalesce(sort_order,0), coalesce(is_primary,false)
    from jsonb_populate_recordset(null::product_images, coalesce(p_payload->'images','[]'))
  on conflict (id) do update set image_url = excluded.image_url, storage_path = excluded.storage_path,
    label = excluded.label, sort_order = excluded.sort_order, is_primary = excluded.is_primary;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('images', n);

  insert into new_combo_offers (id, title, description, size_label, original_price, offer_price, is_active)
  select id, title, coalesce(description,''), coalesce(size_label,'3 × 250 g jars'), original_price, offer_price, coalesce(is_active,true)
    from jsonb_populate_recordset(null::new_combo_offers, coalesce(p_payload->'combos','[]'))
  on conflict (id) do update set title = excluded.title, description = excluded.description,
    size_label = excluded.size_label, original_price = excluded.original_price, offer_price = excluded.offer_price,
    is_active = excluded.is_active;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('combos', n);

  insert into new_combo_offer_items (combo_id, product_id, size_label, quantity)
  select combo_id, product_id, size_label, coalesce(quantity,1)
    from jsonb_populate_recordset(null::new_combo_offer_items, coalesce(p_payload->'comboItems','[]'))
  on conflict (combo_id, product_id, size_label) do update set quantity = excluded.quantity;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('comboItems', n);

  insert into new_promo_codes (code, discount_percent, is_active)
  select upper(code), discount_percent, coalesce(is_active,true)
    from jsonb_populate_recordset(null::new_promo_codes, coalesce(p_payload->'promos','[]'))
  on conflict (code) do update set discount_percent = excluded.discount_percent, is_active = excluded.is_active;
  get diagnostics n = row_count; v_counts := v_counts || jsonb_build_object('promos', n);

  insert into new_customer_admin_audit_logs (actor_user_id, action, target_type, target_id, detail)
  values (auth.uid(), 'CATALOG_IMPORT', 'catalog', 'bulk', v_counts);

  return jsonb_build_object('ok', true, 'counts', v_counts);
end;
$$;
revoke all on function public.new_admin_import_catalog(jsonb) from public, anon;
grant execute on function public.new_admin_import_catalog(jsonb) to authenticated;
