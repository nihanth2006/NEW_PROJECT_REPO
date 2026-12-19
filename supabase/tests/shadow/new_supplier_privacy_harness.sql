-- =============================================================================
-- SHADOW HARNESS (local PostgreSQL only; never run against live).
-- Minimal Supabase-compatible environment for testing the supplier listing privacy
-- policy. It recreates, verbatim from the live catalogue (read-only inspection):
--   * roles anon / authenticated / service_role
--   * auth.uid() (reads request.jwt.claims, like Supabase)
--   * the four helper functions used by the policies: has_role, is_admin,
--     is_approved_manufacturer, is_approved_supplier
--   * the columns needed by those helpers and by the two tables under test
--   * RLS enabled on new_supplier_ingredients and new_supplier_godowns, with the
--     live policies (ingredients_market_read in its CURRENT, pre-migration form)
--   * the live table privileges (authenticated: select/insert/update/delete;
--     service_role: all; anon: none)
-- Not included: triggers, check-constraint-only tables not under test, other modules.
-- =============================================================================

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid
$$;
grant usage on schema auth to anon, authenticated, service_role;

grant usage on schema public to anon, authenticated, service_role;

create table public.platform_user_roles (
  user_id uuid not null,
  role_id text not null,
  granted_at timestamptz not null default now(),
  granted_by uuid,
  revoked_at timestamptz,
  revoked_by uuid,
  primary key (user_id, role_id)
);

create table public.manufacturer_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  company_name text not null default '',
  status text not null default 'DRAFT'
);

create table public.supplier_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  org_name text not null default '',
  contact_person text not null default '',
  email text not null default '',
  mobile text not null default '',
  city text not null default '',
  verification_status text not null default 'DRAFT'
);

create table public.new_supplier_godowns (
  id uuid primary key default gen_random_uuid(),
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  godown_name text not null,
  address text not null default '',
  city text not null default '',
  state text not null default '',
  postal_code text not null default '',
  is_active boolean not null default true,
  storage_capacity_kg numeric,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint new_supplier_godowns_name_check check (length(btrim(godown_name)) between 2 and 120),
  constraint new_supplier_godowns_capacity_check check (storage_capacity_kg is null or storage_capacity_kg > 0),
  constraint new_supplier_godowns_unique unique (supplier_user_id, godown_name)
);

create table public.new_supplier_ingredients (
  id uuid primary key default gen_random_uuid(),
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  godown_id uuid references public.new_supplier_godowns(id) on delete set null,
  ingredient_name text not null,
  ingredient_category text not null default 'Other Raw Materials',
  quality_grade text not null default 'Grade A',
  description text not null default '',
  total_quantity_kg numeric not null default 0,
  available_quantity_kg numeric not null default 0,
  reserved_quantity_kg numeric not null default 0,
  sold_quantity_kg numeric not null default 0,
  price_per_kg numeric,
  stock_status text not null default 'Available',
  is_active boolean not null default true,
  supplier_business_name text not null default 'Verified Supplier',
  city text not null default '',
  state text not null default '',
  godown_name text not null default '',
  godown_address text not null default '',
  postal_code text not null default '',
  available_from_date date not null default current_date,
  custom_quality_specs text not null default '',
  image_urls jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint new_supplier_ingredients_name_check check (length(btrim(ingredient_name)) between 2 and 120),
  constraint new_supplier_ingredients_price_check check (price_per_kg is null or price_per_kg > 0),
  constraint new_supplier_ingredients_available_check check (available_quantity_kg >= 0),
  constraint new_supplier_ingredients_reserved_check check (reserved_quantity_kg >= 0),
  constraint new_supplier_ingredients_sold_check check (sold_quantity_kg >= 0),
  constraint new_supplier_ingredients_total_check check (total_quantity_kg >= 0),
  constraint new_supplier_ingredients_stock_status_check check (stock_status in ('Available', 'Reserved', 'Sold Out'))
);

-- Helper functions, bodies copied from the live catalogue.
create or replace function public.has_role(p_role text) returns boolean
language sql stable security definer set search_path to '' as $function$
  select exists (
    select 1 from public.platform_user_roles r
    where r.user_id = (select auth.uid())
      and r.role_id = p_role
      and r.revoked_at is null
  );
$function$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path to '' as $function$
  select exists (
    select 1 from public.platform_user_roles r
    where r.user_id = (select auth.uid())
      and r.role_id in ('verification_admin', 'super_admin')
      and r.revoked_at is null
  );
$function$;

create or replace function public.is_approved_manufacturer() returns boolean
language sql stable security definer set search_path to '' as $function$
  select public.has_role('manufacturer') and exists (
    select 1 from public.manufacturer_profiles p
    where p.id = (select auth.uid()) and p.status = 'APPROVED'
  );
$function$;

create or replace function public.is_approved_supplier() returns boolean
language sql stable security definer set search_path to '' as $function$
  select public.has_role('supplier') and exists (
    select 1 from public.supplier_profiles p
    where p.id = (select auth.uid()) and p.verification_status = 'APPROVED'
  );
$function$;

-- Row level security and live privileges.
alter table public.new_supplier_ingredients enable row level security;
alter table public.new_supplier_godowns enable row level security;

grant select, insert, update, delete on public.new_supplier_ingredients to authenticated;
grant select, insert, update, delete on public.new_supplier_godowns to authenticated;
grant all on public.new_supplier_godowns, public.new_supplier_ingredients to service_role;

-- Live godown policies (new_mfg_01 / new_supplier_01), verbatim.
create policy godowns_mfg_read on public.new_supplier_godowns for select to authenticated
  using (is_active and (select public.is_approved_manufacturer()));
create policy godowns_owner_all on public.new_supplier_godowns for all to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()))
  with check (supplier_user_id = (select auth.uid()) and (select public.is_approved_supplier()));

-- Live ingredient policies, verbatim. ingredients_market_read is the CURRENT (pre-migration) form.
create policy ingredients_owner_rw on public.new_supplier_ingredients for all to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()))
  with check (supplier_user_id = (select auth.uid()));
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));

-- Shadow stand-in for the INSERT branch of new_supplier_ingredient_guard (new_mfg_01, lines 153-166).
-- Copied so the pending-supplier insert check behaves as on live. Other guard branches are omitted.
create function public.new_supplier_ingredient_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Mirrors new_mfg_internal(): no JWT user and not anon/authenticated = trusted/internal write.
  if tg_op = 'INSERT' and (select auth.uid()) is not null then
    if not public.is_approved_supplier() then
      raise exception 'Only approved suppliers can publish raw material listings.' using errcode = '42501';
    end if;
    new.supplier_user_id := auth.uid();
    new.reserved_quantity_kg := 0;
    new.sold_quantity_kg := 0;
    new.total_quantity_kg := greatest(new.total_quantity_kg, new.available_quantity_kg);
  end if;
  return new;
end; $$;
create trigger new_supplier_ingredient_guard before insert on public.new_supplier_ingredients
  for each row execute function public.new_supplier_ingredient_guard();
