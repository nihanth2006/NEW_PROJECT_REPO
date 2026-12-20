-- PicklePro Customer Module — Migration 01: Catalog, inventory, combos, promos, checkout settings
-- Additive only. Safe to re-run (IF NOT EXISTS / ON CONFLICT guards). No existing data is dropped.

-- ---------------------------------------------------------------------------
-- Categories
-- ---------------------------------------------------------------------------
create table if not exists public.categories (
  id text primary key,
  name text not null unique,
  slug text not null unique,
  description text not null default '',
  display_order integer not null default 0,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Products (public catalogue). Prices are the authoritative server prices.
-- is_available / available_jars / size_stock are DERIVED from new_product_inventory
-- by trigger and must never be written by clients.
-- ---------------------------------------------------------------------------
create table if not exists public.customer_products (
  id text primary key,
  name text not null,
  subtitle text not null default '',
  category text not null,
  category_id text references public.categories(id),
  spice_level text not null check (spice_level in ('Mild','Medium','Spicy','Extra spicy')),
  tangy_level text not null check (tangy_level in ('Low','Balanced','Tangy')),
  price integer not null check (price > 0),
  weight_label text not null default '500 g',
  rating numeric(2,1) not null default 0,
  reviews_count integer not null default 0,
  maker text not null default '',
  origin text not null default '',
  fssai text not null default '',
  image text not null default '',
  description text not null default '',
  ingredients text not null default '',
  storage text not null default '',
  allergens text not null default '',
  traceability text not null default '',
  sizes jsonb not null default '[]'::jsonb,
  taste_attributes jsonb,
  is_active boolean not null default true,
  is_available boolean not null default false,
  manual_out_of_stock boolean not null default false,
  available_jars integer not null default 0,
  size_stock jsonb not null default '{}'::jsonb,
  availability_updated_at timestamptz not null default now(),
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists customer_products_category_idx on public.customer_products(category);
create index if not exists customer_products_available_idx on public.customer_products(is_available);

create table if not exists public.product_images (
  id text primary key,
  product_id text not null references public.customer_products(id) on delete cascade,
  image_url text not null,
  storage_path text,
  label text not null default '',
  sort_order integer not null default 0,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists product_images_product_idx on public.product_images(product_id);
create unique index if not exists product_images_one_primary on public.product_images(product_id) where is_primary;

-- ---------------------------------------------------------------------------
-- Product -> responsible manufacturer routing (one routing manufacturer per product)
-- ---------------------------------------------------------------------------
create table if not exists public.new_product_manufacturer_map (
  product_id text primary key references public.customer_products(id) on delete cascade,
  manufacturer_id uuid not null references public.manufacturer_profiles(id),
  notes text not null default '',
  updated_by uuid,
  updated_at timestamptz not null default now()
);
create index if not exists new_pmm_manufacturer_idx on public.new_product_manufacturer_map(manufacturer_id);

-- ---------------------------------------------------------------------------
-- Finished-jar inventory per product / size / manufacturer.
-- available_jars = sellable now; reserved_jars = held by placed-but-not-dispatched orders.
-- ---------------------------------------------------------------------------
create table if not exists public.new_product_inventory (
  product_id text not null references public.customer_products(id) on delete cascade,
  size_label text not null,
  manufacturer_id uuid not null references public.manufacturer_profiles(id),
  available_jars integer not null default 0 check (available_jars >= 0),
  reserved_jars integer not null default 0 check (reserved_jars >= 0),
  updated_at timestamptz not null default now(),
  primary key (product_id, size_label, manufacturer_id)
);
create index if not exists new_inv_mfg_idx on public.new_product_inventory(manufacturer_id);

-- Inventory movement ledger (audit of every stock change)
create table if not exists public.new_inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id text not null,
  size_label text not null,
  manufacturer_id uuid not null,
  movement text not null check (movement in ('SET','RESERVE','RELEASE','FINALIZE','RESTOCK')),
  quantity integer not null,
  order_id text,
  actor_user_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists new_inv_mov_product_idx on public.new_inventory_movements(product_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Combo offers (server-side priced; expanded into component items at order time)
-- ---------------------------------------------------------------------------
create table if not exists public.new_combo_offers (
  id text primary key,
  title text not null,
  description text not null default '',
  size_label text not null default '3 × 250 g jars',
  original_price integer not null check (original_price > 0),
  offer_price integer not null check (offer_price > 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.new_combo_offer_items (
  combo_id text not null references public.new_combo_offers(id) on delete cascade,
  product_id text not null references public.customer_products(id),
  size_label text not null,
  quantity integer not null default 1 check (quantity > 0),
  primary key (combo_id, product_id, size_label)
);

-- ---------------------------------------------------------------------------
-- Promo codes and checkout settings (server-side pricing inputs)
-- ---------------------------------------------------------------------------
create table if not exists public.new_promo_codes (
  code text primary key check (code = upper(code)),
  discount_percent numeric(5,2) not null check (discount_percent > 0 and discount_percent <= 100),
  is_active boolean not null default true,
  valid_from timestamptz,
  valid_until timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.new_checkout_settings (
  id boolean primary key default true check (id),
  tax_rate numeric(6,4) not null default 0.085 check (tax_rate >= 0 and tax_rate < 1),
  delivery_charge integer not null default 0 check (delivery_charge >= 0),
  min_delivery_lead_days integer not null default 2 check (min_delivery_lead_days >= 0),
  slot_capacity_default integer not null default 50 check (slot_capacity_default > 0),
  cancellation_allowed_statuses text[] not null default array['NEW_ORDER','CONFIRMED'],
  return_window_days integer not null default 7 check (return_window_days > 0),
  updated_at timestamptz not null default now()
);
insert into public.new_checkout_settings (id) values (true) on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Derived availability: recompute product availability from inventory
-- ---------------------------------------------------------------------------
create or replace function public.new_recompute_product_availability(p_product_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_sizes jsonb;
  v_mfg uuid;
begin
  select manufacturer_id into v_mfg from new_product_manufacturer_map where product_id = p_product_id;
  select coalesce(sum(available_jars),0),
         coalesce(jsonb_object_agg(size_label, available_jars) filter (where size_label is not null), '{}'::jsonb)
    into v_total, v_sizes
    from new_product_inventory
   where product_id = p_product_id
     and (v_mfg is null or manufacturer_id = v_mfg);
  if v_mfg is null then
    v_total := 0;
    v_sizes := '{}'::jsonb;
  end if;
  update customer_products
     set available_jars = v_total,
         size_stock = v_sizes,
         is_available = (v_total > 0 and not manual_out_of_stock and is_active),
         availability_updated_at = case
           when is_available is distinct from (v_total > 0 and not manual_out_of_stock and is_active) then now()
           else availability_updated_at end,
         updated_at = now()
   where id = p_product_id;
end;
$$;

create or replace function public.new_trg_inventory_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform new_recompute_product_availability(coalesce(new.product_id, old.product_id));
  return null;
end;
$$;
drop trigger if exists new_inventory_changed on public.new_product_inventory;
create trigger new_inventory_changed after insert or update or delete on public.new_product_inventory
  for each row execute function public.new_trg_inventory_changed();
drop trigger if exists new_mapping_changed on public.new_product_manufacturer_map;
create trigger new_mapping_changed after insert or update or delete on public.new_product_manufacturer_map
  for each row execute function public.new_trg_inventory_changed();

-- Manual out-of-stock toggle also recomputes
create or replace function public.new_trg_product_manual_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.manual_out_of_stock is distinct from old.manual_out_of_stock
     or new.is_active is distinct from old.is_active then
    new.is_available := (new.available_jars > 0 and not new.manual_out_of_stock and new.is_active);
    new.availability_updated_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists new_product_manual_flag on public.customer_products;
create trigger new_product_manual_flag before update on public.customer_products
  for each row execute function public.new_trg_product_manual_flag();

-- ---------------------------------------------------------------------------
-- Manufacturer stock RPCs (approved manufacturer, only for products routed to them)
-- ---------------------------------------------------------------------------
create or replace function public.new_manufacturer_set_stock(p_product_id text, p_size_label text, p_available_jars integer)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_prev integer;
  v_sizes jsonb;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  if not public.is_approved_manufacturer() then raise exception 'Only approved manufacturers can update stock' using errcode = '42501'; end if;
  if not exists (select 1 from new_product_manufacturer_map where product_id = p_product_id and manufacturer_id = v_uid) then
    raise exception 'This product is not assigned to your manufacturing unit' using errcode = '42501';
  end if;
  select sizes into v_sizes from customer_products where id = p_product_id;
  if not exists (select 1 from jsonb_array_elements(coalesce(v_sizes,'[]'::jsonb)) s where s->>'label' = p_size_label) then
    raise exception 'Unknown size % for product %', p_size_label, p_product_id using errcode = '22023';
  end if;
  if p_available_jars is null or p_available_jars < 0 then
    raise exception 'Stock cannot be negative' using errcode = '22023';
  end if;
  select available_jars into v_prev from new_product_inventory
   where product_id = p_product_id and size_label = p_size_label and manufacturer_id = v_uid for update;
  insert into new_product_inventory(product_id, size_label, manufacturer_id, available_jars, updated_at)
  values (p_product_id, p_size_label, v_uid, p_available_jars, now())
  on conflict (product_id, size_label, manufacturer_id)
  do update set available_jars = excluded.available_jars, updated_at = now();
  insert into new_inventory_movements(product_id, size_label, manufacturer_id, movement, quantity, actor_user_id)
  values (p_product_id, p_size_label, v_uid,
          case when coalesce(v_prev,0) = 0 and p_available_jars > 0 then 'RESTOCK' else 'SET' end,
          p_available_jars, v_uid);
  return jsonb_build_object('ok', true, 'productId', p_product_id, 'sizeLabel', p_size_label,
                            'availableJars', p_available_jars, 'previous', coalesce(v_prev,0));
end;
$$;

create or replace function public.new_manufacturer_set_manual_availability(p_product_id text, p_is_available boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_row customer_products%rowtype;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  if not (public.is_admin() or (public.is_approved_manufacturer() and exists (
      select 1 from new_product_manufacturer_map where product_id = p_product_id and manufacturer_id = v_uid))) then
    raise exception 'Not allowed to change availability of this product' using errcode = '42501';
  end if;
  update customer_products set manual_out_of_stock = not p_is_available
   where id = p_product_id returning * into v_row;
  if not found then raise exception 'Product not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('ok', true, 'isAvailable', v_row.is_available, 'manualOutOfStock', v_row.manual_out_of_stock,
                            'availableJars', v_row.available_jars);
end;
$$;

-- Admin: route a product to an approved manufacturer
create or replace function public.new_admin_set_product_manufacturer(p_product_id text, p_manufacturer_id uuid, p_notes text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'Admin only' using errcode = '42501'; end if;
  if p_manufacturer_id is null then
    delete from new_product_manufacturer_map where product_id = p_product_id;
    return jsonb_build_object('ok', true, 'productId', p_product_id, 'manufacturerId', null);
  end if;
  if not exists (select 1 from manufacturer_profiles where id = p_manufacturer_id and status = 'APPROVED') then
    raise exception 'Manufacturer is not approved' using errcode = '22023';
  end if;
  insert into new_product_manufacturer_map(product_id, manufacturer_id, notes, updated_by, updated_at)
  values (p_product_id, p_manufacturer_id, coalesce(p_notes,''), auth.uid(), now())
  on conflict (product_id) do update set manufacturer_id = excluded.manufacturer_id, notes = excluded.notes,
    updated_by = excluded.updated_by, updated_at = now();
  update customer_products cp
     set maker = coalesce(nullif(mp.company_name,''), cp.maker)
    from manufacturer_profiles mp
   where cp.id = p_product_id and mp.id = p_manufacturer_id;
  return jsonb_build_object('ok', true, 'productId', p_product_id, 'manufacturerId', p_manufacturer_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants + RLS: anonymous and authenticated users may READ public catalogue only.
-- ---------------------------------------------------------------------------
alter table public.categories enable row level security;
alter table public.customer_products enable row level security;
alter table public.product_images enable row level security;
alter table public.new_product_manufacturer_map enable row level security;
alter table public.new_product_inventory enable row level security;
alter table public.new_inventory_movements enable row level security;
alter table public.new_combo_offers enable row level security;
alter table public.new_combo_offer_items enable row level security;
alter table public.new_promo_codes enable row level security;
alter table public.new_checkout_settings enable row level security;

grant select on public.categories, public.customer_products, public.product_images,
  public.new_combo_offers, public.new_combo_offer_items, public.new_checkout_settings to anon, authenticated;
grant select on public.new_product_manufacturer_map, public.new_product_inventory, public.new_inventory_movements to authenticated;

drop policy if exists categories_public_read on public.categories;
create policy categories_public_read on public.categories for select to anon, authenticated using (true);
drop policy if exists products_public_read on public.customer_products;
create policy products_public_read on public.customer_products for select to anon, authenticated using (is_active or public.is_admin());
drop policy if exists product_images_public_read on public.product_images;
create policy product_images_public_read on public.product_images for select to anon, authenticated using (true);
drop policy if exists combos_public_read on public.new_combo_offers;
create policy combos_public_read on public.new_combo_offers for select to anon, authenticated using (is_active);
drop policy if exists combo_items_public_read on public.new_combo_offer_items;
create policy combo_items_public_read on public.new_combo_offer_items for select to anon, authenticated using (true);
drop policy if exists checkout_settings_read on public.new_checkout_settings;
create policy checkout_settings_read on public.new_checkout_settings for select to anon, authenticated using (true);
-- promo codes: not listable by clients (validated server-side only)

drop policy if exists pmm_read on public.new_product_manufacturer_map;
create policy pmm_read on public.new_product_manufacturer_map for select to authenticated
  using (manufacturer_id = auth.uid() or public.is_admin());
drop policy if exists inventory_read on public.new_product_inventory;
create policy inventory_read on public.new_product_inventory for select to authenticated
  using (manufacturer_id = auth.uid() or public.is_admin());
drop policy if exists inv_mov_read on public.new_inventory_movements;
create policy inv_mov_read on public.new_inventory_movements for select to authenticated
  using (manufacturer_id = auth.uid() or public.is_admin());

revoke all on function public.new_recompute_product_availability(text) from public, anon, authenticated;
revoke all on function public.new_trg_inventory_changed() from public, anon, authenticated;
revoke all on function public.new_trg_product_manual_flag() from public, anon, authenticated;
revoke all on function public.new_manufacturer_set_stock(text, text, integer) from public, anon;
revoke all on function public.new_manufacturer_set_manual_availability(text, boolean) from public, anon;
revoke all on function public.new_admin_set_product_manufacturer(text, uuid, text) from public, anon;
grant execute on function public.new_manufacturer_set_stock(text, text, integer) to authenticated;
grant execute on function public.new_manufacturer_set_manual_availability(text, boolean) to authenticated;
grant execute on function public.new_admin_set_product_manufacturer(text, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: public product-images bucket (read: everyone; write: admins only)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists new_product_images_admin_insert on storage.objects;
create policy new_product_images_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin());
drop policy if exists new_product_images_admin_update on storage.objects;
create policy new_product_images_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and public.is_admin())
  with check (bucket_id = 'product-images' and public.is_admin());
-- (01b) admins need SELECT on objects for upsert uploads; public reads go through the public URL
drop policy if exists new_product_images_admin_select on storage.objects;
create policy new_product_images_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and public.is_admin());
drop policy if exists new_product_images_admin_delete on storage.objects;
create policy new_product_images_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and public.is_admin());

-- Realtime: product availability changes are public catalogue data
do $$ begin
  begin alter publication supabase_realtime add table public.customer_products; exception when duplicate_object then null; end;
end $$;
