-- =====================================================================
-- PicklePro Manufacturer Module — Migration 01
-- Supplier listings, direct requirements, open requests + offers,
-- the ONE unified manufacturer↔supplier business chat, quotations,
-- purchase orders and supplier (Razorpay) payment requests.
--
-- Security model
--   * Every table has RLS. Clients only touch rows they participate in.
--   * Trigger functions validate every client write (sender identity,
--     participant checks, quotation status machine, immutable columns).
--   * Money / PO state changes happen only inside SECURITY DEFINER RPCs.
--     Payment state is writable only by the service role (Edge Functions
--     that verify the Razorpay signature / webhook) — never by clients.
--   * "Internal" writes (from our own definer functions, cron or the
--     service role) are recognised by new_mfg_internal().
-- Table names match the contracts already used by the app services
-- (newBusinessChatService, newSupplierHubService) so the existing UI
-- keeps working against the real backend.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
create or replace function public.new_mfg_internal()
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(current_setting('app.new_mfg_internal', true), '') = 'on'
      or coalesce(auth.jwt() ->> 'role', '') = 'service_role'
      or ((select auth.uid()) is null
          and coalesce(auth.jwt() ->> 'role', '') not in ('anon', 'authenticated'));
$$;

drop function if exists public.new_mfg_set_internal();
-- Scoped "internal write" marker: our definer functions set it on entry and
-- restore the previous value before returning, so it never leaks to other rows.
create or replace function public.new_mfg_begin_internal()
returns text language plpgsql volatile set search_path = '' as $$
declare v text := coalesce(current_setting('app.new_mfg_internal', true), '');
begin perform set_config('app.new_mfg_internal', 'on', true); return v; end; $$;
create or replace function public.new_mfg_end_internal(p_prev text)
returns void language plpgsql volatile set search_path = '' as $$
begin perform set_config('app.new_mfg_internal', coalesce(p_prev, ''), true); end; $$;
revoke all on function public.new_mfg_begin_internal() from public, anon, authenticated;
revoke all on function public.new_mfg_end_internal(text) from public, anon, authenticated;

create or replace function public.new_mfg_short_id(p_prefix text)
returns text
language sql volatile
set search_path = ''
as $$ select p_prefix || '-' || replace(gen_random_uuid()::text, '-', ''); $$;

-- Approved-party lookups that bypass profile RLS (only return public business facts)
create or replace function public.new_mfg_manufacturer_info(p_user_id uuid)
returns table (approved boolean, company_name text, city text, state text)
language sql stable security definer
set search_path = ''
as $$
  select p.status = 'APPROVED',
         coalesce(nullif(p.company_name, ''), nullif(p.full_name, ''), 'Manufacturer Partner'),
         coalesce(p.city, ''), coalesce(p.state, '')
  from public.manufacturer_profiles p where p.id = p_user_id;
$$;

create or replace function public.new_mfg_supplier_info(p_user_id uuid)
returns table (approved boolean, org_name text, city text, state text)
language sql stable security definer
set search_path = ''
as $$
  select p.verification_status = 'APPROVED',
         coalesce(nullif(p.org_name, ''), nullif(p.contact_person, ''), 'Verified Supplier'),
         coalesce(p.city, ''), coalesce(p.state, '')
  from public.supplier_profiles p where p.id = p_user_id;
$$;
revoke all on function public.new_mfg_manufacturer_info(uuid) from public, anon;
revoke all on function public.new_mfg_supplier_info(uuid) from public, anon;
grant execute on function public.new_mfg_manufacturer_info(uuid) to authenticated, service_role;
grant execute on function public.new_mfg_supplier_info(uuid) to authenticated, service_role;

create or replace function public.new_mfg_touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end; $$;

-- =====================================================================
-- 1. SUPPLIER GODOWNS + INGREDIENT LISTINGS
-- =====================================================================
create table if not exists public.new_supplier_godowns (
  id uuid primary key default gen_random_uuid(),
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  godown_name text not null check (length(btrim(godown_name)) between 2 and 120),
  address text not null default '',
  city text not null default '',
  state text not null default '',
  postal_code text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (supplier_user_id, godown_name)
);
create index if not exists new_supplier_godowns_supplier_idx on public.new_supplier_godowns (supplier_user_id);

create table if not exists public.new_supplier_ingredients (
  id uuid primary key default gen_random_uuid(),
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  godown_id uuid references public.new_supplier_godowns(id) on delete set null,
  supplier_business_name text not null default 'Verified Supplier',
  ingredient_name text not null check (length(btrim(ingredient_name)) between 2 and 120),
  ingredient_category text not null default 'Spices & Chillies',
  total_quantity_kg numeric(14,3) not null default 0 check (total_quantity_kg >= 0),
  available_quantity_kg numeric(14,3) not null default 0 check (available_quantity_kg >= 0),
  reserved_quantity_kg numeric(14,3) not null default 0 check (reserved_quantity_kg >= 0),
  sold_quantity_kg numeric(14,3) not null default 0 check (sold_quantity_kg >= 0),
  quality_grade text not null default 'Grade A',
  custom_quality_specs text not null default '',
  price_per_kg numeric(12,2) check (price_per_kg is null or price_per_kg > 0),
  available_from_date date not null default current_date,
  godown_name text not null default '',
  godown_address text not null default '',
  city text not null default '',
  state text not null default '',
  postal_code text not null default '',
  description text not null default '',
  image_urls jsonb not null default '[]'::jsonb,
  stock_status text not null default 'Available' check (stock_status in ('Available','Reserved','Sold Out')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_supplier_ingredients_supplier_idx on public.new_supplier_ingredients (supplier_user_id);
create index if not exists new_supplier_ingredients_active_idx on public.new_supplier_ingredients (is_active, ingredient_name);

create table if not exists public.new_ingredient_stock_logs (
  id uuid primary key default gen_random_uuid(),
  ingredient_id uuid not null references public.new_supplier_ingredients(id) on delete cascade,
  supplier_user_id uuid not null,
  actor_user_id uuid,
  change_type text not null,
  delta_kg numeric(14,3) not null default 0,
  previous_available_kg numeric(14,3) not null default 0,
  new_available_kg numeric(14,3) not null default 0,
  previous_reserved_kg numeric(14,3) not null default 0,
  new_reserved_kg numeric(14,3) not null default 0,
  reference_requirement_id uuid,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists new_ingredient_stock_logs_ing_idx on public.new_ingredient_stock_logs (ingredient_id, created_at desc);

-- Listing guard: identity, denormalised business name, protected stock columns
create or replace function public.new_supplier_ingredient_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_name text; v_g public.new_supplier_godowns%rowtype;
begin
  if not public.new_mfg_internal() then
    if tg_op = 'INSERT' then
      if not public.is_approved_supplier() then
        raise exception 'Only approved suppliers can publish raw material listings.' using errcode = '42501';
      end if;
      new.supplier_user_id := auth.uid();
      new.reserved_quantity_kg := 0;
      new.sold_quantity_kg := 0;
      new.total_quantity_kg := greatest(new.total_quantity_kg, new.available_quantity_kg);
    else
      if new.supplier_user_id is distinct from old.supplier_user_id then
        raise exception 'Listing owner cannot change.' using errcode = '42501';
      end if;
      -- reserved / sold move only through requirement + PO RPCs
      new.reserved_quantity_kg := old.reserved_quantity_kg;
      new.sold_quantity_kg := old.sold_quantity_kg;
      new.total_quantity_kg := new.available_quantity_kg + old.reserved_quantity_kg + old.sold_quantity_kg;
      new.created_at := old.created_at;
    end if;
  end if;

  select s.org_name into v_name from public.new_mfg_supplier_info(new.supplier_user_id) s;
  new.supplier_business_name := coalesce(v_name, new.supplier_business_name, 'Verified Supplier');

  if new.godown_id is not null then
    select * into v_g from public.new_supplier_godowns g where g.id = new.godown_id;
    if not found or v_g.supplier_user_id <> new.supplier_user_id then
      raise exception 'Godown does not belong to this supplier.' using errcode = '42501';
    end if;
    new.godown_name := v_g.godown_name; new.godown_address := v_g.address;
    new.city := v_g.city; new.state := v_g.state; new.postal_code := v_g.postal_code;
  end if;

  if new.available_quantity_kg <= 0 and new.reserved_quantity_kg <= 0 then
    new.stock_status := 'Sold Out';
  elsif new.available_quantity_kg <= 0 then
    new.stock_status := 'Reserved';
  elsif new.stock_status = 'Sold Out' then
    new.stock_status := 'Available';
  end if;
  new.updated_at := now();
  return new;
end; $$;

drop trigger if exists new_supplier_ingredient_guard on public.new_supplier_ingredients;
create trigger new_supplier_ingredient_guard before insert or update on public.new_supplier_ingredients
  for each row execute function public.new_supplier_ingredient_guard();

create or replace function public.new_supplier_ingredient_log()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.new_ingredient_stock_logs (ingredient_id, supplier_user_id, actor_user_id, change_type,
      delta_kg, previous_available_kg, new_available_kg, previous_reserved_kg, new_reserved_kg, note)
    values (new.id, new.supplier_user_id, auth.uid(), 'CREATED', new.available_quantity_kg, 0,
      new.available_quantity_kg, 0, new.reserved_quantity_kg, 'Published raw ingredient listing');
  elsif new.available_quantity_kg is distinct from old.available_quantity_kg
     or new.reserved_quantity_kg is distinct from old.reserved_quantity_kg
     or new.is_active is distinct from old.is_active then
    insert into public.new_ingredient_stock_logs (ingredient_id, supplier_user_id, actor_user_id, change_type,
      delta_kg, previous_available_kg, new_available_kg, previous_reserved_kg, new_reserved_kg,
      reference_requirement_id, note)
    values (new.id, new.supplier_user_id, auth.uid(),
      coalesce(nullif(current_setting('app.new_stock_change_type', true), ''), 'EDITED'),
      new.available_quantity_kg - old.available_quantity_kg, old.available_quantity_kg, new.available_quantity_kg,
      old.reserved_quantity_kg, new.reserved_quantity_kg,
      nullif(current_setting('app.new_stock_ref', true), '')::uuid,
      coalesce(current_setting('app.new_stock_note', true), ''));
  end if;
  return null;
end; $$;
drop trigger if exists new_supplier_ingredient_log on public.new_supplier_ingredients;
create trigger new_supplier_ingredient_log after insert or update on public.new_supplier_ingredients
  for each row execute function public.new_supplier_ingredient_log();

drop trigger if exists new_supplier_godowns_touch on public.new_supplier_godowns;
create trigger new_supplier_godowns_touch before update on public.new_supplier_godowns
  for each row execute function public.new_mfg_touch_updated_at();

alter table public.new_supplier_godowns enable row level security;
alter table public.new_supplier_ingredients enable row level security;
alter table public.new_ingredient_stock_logs enable row level security;

drop policy if exists godowns_owner_all on public.new_supplier_godowns;
create policy godowns_owner_all on public.new_supplier_godowns for all to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()))
  with check (supplier_user_id = (select auth.uid()) and (select public.is_approved_supplier()));
drop policy if exists godowns_mfg_read on public.new_supplier_godowns;
create policy godowns_mfg_read on public.new_supplier_godowns for select to authenticated
  using (is_active and (select public.is_approved_manufacturer()));

drop policy if exists ingredients_owner_rw on public.new_supplier_ingredients;
create policy ingredients_owner_rw on public.new_supplier_ingredients for all to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()))
  with check (supplier_user_id = (select auth.uid()));
drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));

drop policy if exists stock_logs_read on public.new_ingredient_stock_logs;
create policy stock_logs_read on public.new_ingredient_stock_logs for select to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()));

grant select, insert, update, delete on public.new_supplier_godowns to authenticated;
grant select, insert, update, delete on public.new_supplier_ingredients to authenticated;
grant select on public.new_ingredient_stock_logs to authenticated;
grant all on public.new_supplier_godowns, public.new_supplier_ingredients, public.new_ingredient_stock_logs to service_role;

-- Supplier stock adjustment RPC (used by Supplier Hub "adjust stock")
create or replace function public.new_adjust_ingredient_stock(
  p_ingredient_id uuid, p_new_available_kg numeric default null, p_stock_status text default null,
  p_is_active boolean default null, p_note text default '')
returns public.new_supplier_ingredients
language plpgsql security definer set search_path = '' as $$
declare v public.new_supplier_ingredients%rowtype;
begin
  select * into v from public.new_supplier_ingredients where id = p_ingredient_id for update;
  if not found or v.supplier_user_id <> auth.uid() then
    raise exception 'Listing not found.' using errcode = '42501';
  end if;
  if p_new_available_kg is not null and p_new_available_kg < 0 then
    raise exception 'Available quantity cannot be negative.';
  end if;
  perform set_config('app.new_stock_change_type', 'ADJUSTED', true);
  perform set_config('app.new_stock_note', left(coalesce(p_note, ''), 300), true);
  update public.new_supplier_ingredients
     set available_quantity_kg = coalesce(p_new_available_kg, available_quantity_kg),
         stock_status = case when p_stock_status in ('Available','Reserved','Sold Out') then p_stock_status else stock_status end,
         is_active = coalesce(p_is_active, is_active)
   where id = p_ingredient_id returning * into v;
  perform set_config('app.new_stock_change_type', '', true);
  return v;
end; $$;

create or replace function public.new_delete_supplier_ingredient(p_ingredient_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.new_supplier_ingredients%rowtype;
begin
  select * into v from public.new_supplier_ingredients where id = p_ingredient_id for update;
  if not found or v.supplier_user_id <> auth.uid() then
    raise exception 'Listing not found.' using errcode = '42501';
  end if;
  if v.reserved_quantity_kg > 0 or v.sold_quantity_kg > 0 or exists (
       select 1 from public.new_manufacturer_requirements r where r.ingredient_listing_id = p_ingredient_id) then
    -- keep history: deactivate instead of deleting
    update public.new_supplier_ingredients set is_active = false where id = p_ingredient_id;
  else
    delete from public.new_supplier_ingredients where id = p_ingredient_id;
  end if;
end; $$;

-- =====================================================================
-- 2. DIRECT REQUIREMENTS (manufacturer → a specific supplier listing)
-- =====================================================================
create table if not exists public.new_manufacturer_requirements (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id) on delete cascade,
  manufacturer_business_name text not null default 'Manufacturer Partner',
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  supplier_business_name text,
  ingredient_listing_id uuid not null references public.new_supplier_ingredients(id) on delete restrict,
  ingredient_name text not null,
  required_quantity_kg numeric(14,3) not null check (required_quantity_kg > 0),
  required_quality_grade text not null default '',
  desired_purchase_date date,
  desired_delivery_date date,
  manufacturer_delivery_location text not null default '',
  additional_requirements text not null default '',
  godown_name text not null default '',
  supplier_city text not null default '',
  supplier_state text not null default '',
  status text not null default 'pending'
    check (status in ('pending','in_discussion','confirmed','rejected','cancelled','fulfilled')),
  supplier_response_note text not null default '',
  reserved_quantity_kg numeric(14,3) not null default 0 check (reserved_quantity_kg >= 0),
  stock_reserved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_mfg_requirements_mfg_idx on public.new_manufacturer_requirements (manufacturer_user_id, created_at desc);
create index if not exists new_mfg_requirements_sup_idx on public.new_manufacturer_requirements (supplier_user_id, created_at desc);

create or replace function public.new_requirement_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_l public.new_supplier_ingredients%rowtype; v_m record;
begin
  if public.new_mfg_internal() then new.updated_at := now(); return new; end if;
  if tg_op = 'INSERT' then
    if not public.is_approved_manufacturer() then
      raise exception 'Only approved manufacturers can send raw material requirements.' using errcode = '42501';
    end if;
    select * into v_l from public.new_supplier_ingredients where id = new.ingredient_listing_id and is_active;
    if not found then raise exception 'Selected ingredient listing not found.'; end if;
    select * into v_m from public.new_mfg_manufacturer_info(auth.uid());
    new.manufacturer_user_id := auth.uid();
    new.manufacturer_business_name := v_m.company_name;
    new.supplier_user_id := v_l.supplier_user_id;
    new.supplier_business_name := v_l.supplier_business_name;
    new.ingredient_name := v_l.ingredient_name;
    new.godown_name := v_l.godown_name;
    new.supplier_city := v_l.city;
    new.supplier_state := v_l.state;
    new.status := 'pending';
    new.reserved_quantity_kg := 0;
    new.stock_reserved_at := null;
    new.supplier_response_note := '';
    return new;
  end if;
  raise exception 'Requirements change only through new_confirm_requirement_and_reserve_stock.' using errcode = '42501';
end; $$;
drop trigger if exists new_requirement_guard on public.new_manufacturer_requirements;
create trigger new_requirement_guard before insert or update on public.new_manufacturer_requirements
  for each row execute function public.new_requirement_guard();

create or replace function public.new_requirement_notify()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.new_notify(new.supplier_user_id, 'supplier', 'PROCUREMENT_REQUIREMENT',
      'New raw material requirement',
      new.manufacturer_business_name || ' needs ' || new.required_quantity_kg || ' kg of ' || new.ingredient_name,
      'cube-outline', '/supplier/newIncomingRequests', null, 'req-new:' || new.id);
  elsif new.status is distinct from old.status then
    perform public.new_notify(new.manufacturer_user_id, 'manufacturer', 'PROCUREMENT_REQUIREMENT',
      'Requirement ' || replace(new.status, '_', ' '),
      new.ingredient_name || ' (' || new.required_quantity_kg || ' kg) — ' || coalesce(nullif(new.supplier_response_note, ''), 'status updated'),
      'cube-outline', '/manufacturer/newMyIngredientRequests', null, 'req-' || new.status || ':' || new.id);
  end if;
  return null;
end; $$;
drop trigger if exists new_requirement_notify on public.new_manufacturer_requirements;
create trigger new_requirement_notify after insert or update on public.new_manufacturer_requirements
  for each row execute function public.new_requirement_notify();

alter table public.new_manufacturer_requirements enable row level security;
drop policy if exists requirements_party_read on public.new_manufacturer_requirements;
create policy requirements_party_read on public.new_manufacturer_requirements for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or supplier_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists requirements_mfg_insert on public.new_manufacturer_requirements;
create policy requirements_mfg_insert on public.new_manufacturer_requirements for insert to authenticated
  with check (manufacturer_user_id = (select auth.uid()));
grant select, insert on public.new_manufacturer_requirements to authenticated;
grant all on public.new_manufacturer_requirements to service_role;

-- Supplier confirm (reserves listing stock) / reject / in_discussion / fulfill; manufacturer cancel.
create or replace function public.new_confirm_requirement_and_reserve_stock(
  p_requirement_id uuid, p_action text, p_supplier_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_prev_int text;
  r public.new_manufacturer_requirements%rowtype;
  l public.new_supplier_ingredients%rowtype;
  v_uid uuid := auth.uid();
  v_action text := lower(coalesce(p_action, ''));
  v_new_status text;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into r from public.new_manufacturer_requirements where id = p_requirement_id for update;
  if not found or (v_uid <> r.supplier_user_id and v_uid <> r.manufacturer_user_id) then
    raise exception 'Requirement not found.' using errcode = '42501';
  end if;
  select * into l from public.new_supplier_ingredients where id = r.ingredient_listing_id for update;

  if v_action = 'cancel' then
    if v_uid <> r.manufacturer_user_id then raise exception 'Only the manufacturer can cancel.' using errcode = '42501'; end if;
    if r.status not in ('pending','in_discussion','confirmed') then raise exception 'Requirement is already %.', r.status; end if;
    v_new_status := 'cancelled';
  elsif v_uid <> r.supplier_user_id then
    raise exception 'Only the supplier can respond to this requirement.' using errcode = '42501';
  elsif v_action in ('confirm','confirmed') then
    if r.status not in ('pending','in_discussion') then raise exception 'Requirement is already %.', r.status; end if;
    if l.available_quantity_kg < r.required_quantity_kg then
      raise exception 'Insufficient listing stock: % kg available, % kg required.', l.available_quantity_kg, r.required_quantity_kg;
    end if;
    v_new_status := 'confirmed';
  elsif v_action in ('reject','rejected') then
    if r.status not in ('pending','in_discussion','confirmed') then raise exception 'Requirement is already %.', r.status; end if;
    v_new_status := 'rejected';
  elsif v_action = 'in_discussion' then
    if r.status not in ('pending','in_discussion') then raise exception 'Requirement is already %.', r.status; end if;
    v_new_status := 'in_discussion';
  elsif v_action in ('fulfill','fulfilled') then
    if r.status <> 'confirmed' then raise exception 'Only confirmed requirements can be fulfilled.'; end if;
    v_new_status := 'fulfilled';
  else
    raise exception 'Unsupported action %.', p_action;
  end if;

  perform set_config('app.new_stock_ref', r.id::text, true);
  if v_new_status = 'confirmed' then
    perform set_config('app.new_stock_change_type', 'RESERVED', true);
    update public.new_supplier_ingredients
       set available_quantity_kg = available_quantity_kg - r.required_quantity_kg,
           reserved_quantity_kg = reserved_quantity_kg + r.required_quantity_kg
     where id = l.id returning * into l;
    r.reserved_quantity_kg := r.required_quantity_kg;
    r.stock_reserved_at := now();
  elsif v_new_status in ('cancelled','rejected') and r.reserved_quantity_kg > 0 then
    perform set_config('app.new_stock_change_type', 'RELEASED', true);
    update public.new_supplier_ingredients
       set available_quantity_kg = available_quantity_kg + r.reserved_quantity_kg,
           reserved_quantity_kg = greatest(0, reserved_quantity_kg - r.reserved_quantity_kg)
     where id = l.id returning * into l;
    r.reserved_quantity_kg := 0;
  elsif v_new_status = 'fulfilled' and r.reserved_quantity_kg > 0 then
    perform set_config('app.new_stock_change_type', 'SOLD', true);
    update public.new_supplier_ingredients
       set reserved_quantity_kg = greatest(0, reserved_quantity_kg - r.reserved_quantity_kg),
           sold_quantity_kg = sold_quantity_kg + r.reserved_quantity_kg
     where id = l.id returning * into l;
    r.reserved_quantity_kg := 0;
  end if;
  perform set_config('app.new_stock_change_type', '', true);
  perform set_config('app.new_stock_ref', '', true);

  update public.new_manufacturer_requirements
     set status = v_new_status,
         supplier_response_note = case when v_uid = r.supplier_user_id then left(coalesce(p_supplier_note, ''), 500) else supplier_response_note end,
         reserved_quantity_kg = r.reserved_quantity_kg,
         stock_reserved_at = r.stock_reserved_at
   where id = r.id returning * into r;

  perform public.new_mfg_end_internal(v_prev_int); return jsonb_build_object('requirement', to_jsonb(r), 'ingredient', to_jsonb(l));
end; $$;

-- =====================================================================
-- 3. OPEN REQUESTS (broadcast to all approved suppliers) + OFFERS
--    Status: draft → open → offers_received → accepted → closed | cancelled
-- =====================================================================
create table if not exists public.new_open_requests (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id) on delete cascade,
  manufacturer_name text not null default 'Manufacturer Partner',
  ingredient_name text not null check (length(btrim(ingredient_name)) between 2 and 120),
  ingredient_category text not null default 'Spices & Chillies',
  required_quantity numeric(14,3) not null check (required_quantity > 0),
  unit text not null default 'kg',
  quality_grade text,
  specifications text,
  preferred_supplier_type text not null default 'Any Supplier',
  delivery_location text not null default '',
  required_delivery_date date,
  maximum_expected_price numeric(12,2) check (maximum_expected_price is null or maximum_expected_price > 0),
  additional_instructions text,
  status text not null default 'open'
    check (status in ('draft','open','offers_received','accepted','closed','cancelled')),
  offers_count integer not null default 0,
  accepted_offer_id uuid,
  purchase_order_id uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_open_requests_status_idx on public.new_open_requests (status, created_at desc);
create index if not exists new_open_requests_mfg_idx on public.new_open_requests (manufacturer_user_id, created_at desc);

create table if not exists public.new_open_request_offers (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.new_open_requests(id) on delete cascade,
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  supplier_name text not null default 'Verified Supplier',
  supplier_message text not null default '',
  offered_quantity numeric(14,3) not null check (offered_quantity > 0),
  offered_price numeric(12,2) not null check (offered_price > 0),
  offered_delivery_date date,
  status text not null default 'submitted' check (status in ('submitted','accepted','rejected','withdrawn')),
  conversation_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists new_open_request_offers_one_active
  on public.new_open_request_offers (request_id, supplier_user_id) where status in ('submitted','accepted');

create or replace function public.new_open_request_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text;
begin
  if public.new_mfg_internal() then new.updated_at := now(); return new; end if;
  if tg_op = 'INSERT' then
    if not public.is_approved_manufacturer() then
      raise exception 'Only approved manufacturers can publish open requests.' using errcode = '42501';
    end if;
    select m.company_name into v_name from public.new_mfg_manufacturer_info(auth.uid()) m;
    new.manufacturer_user_id := auth.uid();
    new.manufacturer_name := coalesce(v_name, 'Manufacturer Partner');
    if new.status not in ('draft','open') then new.status := 'open'; end if;
    new.offers_count := 0; new.accepted_offer_id := null; new.purchase_order_id := null;
    new.published_at := case when new.status = 'open' then now() else null end;
    return new;
  end if;
  -- UPDATE by the owner
  if new.manufacturer_user_id <> old.manufacturer_user_id or new.offers_count <> old.offers_count
     or new.accepted_offer_id is distinct from old.accepted_offer_id
     or new.purchase_order_id is distinct from old.purchase_order_id then
    raise exception 'Protected open request fields cannot be changed.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status in ('open','cancelled'))
         or (old.status in ('open','offers_received') and new.status in ('closed','cancelled'))
         or (old.status = 'accepted' and new.status = 'closed')) then
      raise exception 'Open request cannot move from % to %.', old.status, new.status;
    end if;
    if new.status = 'open' then new.published_at := now(); end if;
  elsif old.status not in ('draft','open') then
    raise exception 'Open request details are locked once offers arrive.';
  end if;
  new.updated_at := now();
  return new;
end; $$;
drop trigger if exists new_open_request_guard on public.new_open_requests;
create trigger new_open_request_guard before insert or update on public.new_open_requests
  for each row execute function public.new_open_request_guard();

create or replace function public.new_open_request_offer_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_req public.new_open_requests%rowtype; v_name text;
begin
  if public.new_mfg_internal() then new.updated_at := now(); return new; end if;
  if tg_op = 'INSERT' then
    if not public.is_approved_supplier() then
      raise exception 'Only approved suppliers can submit offers.' using errcode = '42501';
    end if;
    select * into v_req from public.new_open_requests where id = new.request_id for update;
    if not found or v_req.status not in ('open','offers_received') then
      raise exception 'This open request is not accepting offers.';
    end if;
    select s.org_name into v_name from public.new_mfg_supplier_info(auth.uid()) s;
    new.supplier_user_id := auth.uid();
    new.supplier_name := coalesce(v_name, 'Verified Supplier');
    new.status := 'submitted';
    new.conversation_id := null;
    return new;
  end if;
  -- supplier may only withdraw a submitted offer
  if old.supplier_user_id <> auth.uid() or old.status <> 'submitted' or new.status <> 'withdrawn'
     or new.offered_price <> old.offered_price or new.offered_quantity <> old.offered_quantity then
    raise exception 'Offers can only be withdrawn by the supplier while submitted.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end; $$;
drop trigger if exists new_open_request_offer_guard on public.new_open_request_offers;
create trigger new_open_request_offer_guard before insert or update on public.new_open_request_offers
  for each row execute function public.new_open_request_offer_guard();

create or replace function public.new_open_request_offer_after()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; v_req public.new_open_requests%rowtype;
begin
v_prev_int := public.new_mfg_begin_internal();
  update public.new_open_requests r
     set offers_count = (select count(*) from public.new_open_request_offers o
                          where o.request_id = r.id and o.status in ('submitted','accepted')),
         status = case when r.status = 'open' and tg_op = 'INSERT' then 'offers_received' else r.status end
   where r.id = new.request_id returning * into v_req;
  if tg_op = 'INSERT' then
    perform public.new_notify(v_req.manufacturer_user_id, 'manufacturer', 'OPEN_REQUEST_OFFER',
      'New offer received', new.supplier_name || ' offered ' || new.offered_quantity || ' ' || v_req.unit
        || ' of ' || v_req.ingredient_name || ' at Rs. ' || new.offered_price || '/' || v_req.unit,
      'pricetags-outline', '/manufacturer/newOpenRequests', null, 'offer:' || new.id);
  end if;
  perform public.new_mfg_end_internal(v_prev_int); return null;
end; $$;
drop trigger if exists new_open_request_offer_after on public.new_open_request_offers;
create trigger new_open_request_offer_after after insert or update on public.new_open_request_offers
  for each row execute function public.new_open_request_offer_after();

create or replace function public.new_open_request_owned(p_request_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.new_open_requests r where r.id = p_request_id and r.manufacturer_user_id = (select auth.uid()));
$$;
create or replace function public.new_open_request_has_my_offer(p_request_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.new_open_request_offers o where o.request_id = p_request_id and o.supplier_user_id = (select auth.uid()));
$$;
revoke all on function public.new_open_request_owned(uuid) from public, anon;
revoke all on function public.new_open_request_has_my_offer(uuid) from public, anon;
grant execute on function public.new_open_request_owned(uuid) to authenticated, service_role;
grant execute on function public.new_open_request_has_my_offer(uuid) to authenticated, service_role;

alter table public.new_open_requests enable row level security;
alter table public.new_open_request_offers enable row level security;

drop policy if exists open_requests_owner on public.new_open_requests;
create policy open_requests_owner on public.new_open_requests for all to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))
  with check (manufacturer_user_id = (select auth.uid()));
drop policy if exists open_requests_supplier_read on public.new_open_requests;
create policy open_requests_supplier_read on public.new_open_requests for select to authenticated
  using (status in ('open','offers_received') and (select public.is_approved_supplier()));
drop policy if exists open_requests_offerer_read on public.new_open_requests;
create policy open_requests_offerer_read on public.new_open_requests for select to authenticated
  using ((select public.new_open_request_has_my_offer(id)));

drop policy if exists offers_supplier on public.new_open_request_offers;
create policy offers_supplier on public.new_open_request_offers for all to authenticated
  using (supplier_user_id = (select auth.uid()))
  with check (supplier_user_id = (select auth.uid()));
drop policy if exists offers_request_owner_read on public.new_open_request_offers;
create policy offers_request_owner_read on public.new_open_request_offers for select to authenticated
  using ((select public.is_admin()) or public.new_open_request_owned(request_id));

grant select, insert, update on public.new_open_requests to authenticated;
grant select, insert, update on public.new_open_request_offers to authenticated;
grant all on public.new_open_requests, public.new_open_request_offers to service_role;

-- =====================================================================
-- 4. UNIFIED BUSINESS CHAT (single system for manufacturer ↔ supplier)
-- =====================================================================
create table if not exists public.new_business_conversations (
  id text primary key,
  manufacturer_user_id uuid not null references auth.users(id) on delete cascade,
  manufacturer_name text not null default 'Manufacturer Partner',
  manufacturer_verified boolean not null default true,
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  supplier_name text not null default 'Verified Supplier',
  supplier_verified boolean not null default true,
  request_id text not null default 'DIRECT',
  is_direct_chat boolean not null default false,
  ingredient_name text not null default 'Direct Business Inquiry',
  required_quantity numeric(14,3) not null default 0,
  unit text not null default 'kg',
  delivery_location text not null default '',
  ingredient_listing_id text,
  requirement_id text,
  open_request_id uuid,
  desired_purchase_date date,
  desired_delivery_date date,
  godown_name text,
  supplier_city text,
  supplier_state text,
  conversation_status text not null default 'active' check (conversation_status in ('active','archived')),
  last_message_id text,
  last_message_preview text not null default '',
  last_message_at timestamptz,
  manufacturer_unread_count integer not null default 0,
  supplier_unread_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (manufacturer_user_id, supplier_user_id, request_id)
);
create index if not exists new_biz_conv_mfg_idx on public.new_business_conversations (manufacturer_user_id, updated_at desc);
create index if not exists new_biz_conv_sup_idx on public.new_business_conversations (supplier_user_id, updated_at desc);

create table if not exists public.new_business_messages (
  id text primary key,
  conversation_id text not null references public.new_business_conversations(id) on delete cascade,
  sender_id uuid not null,
  sender_role text not null check (sender_role in ('manufacturer','supplier','system')),
  message_type text not null default 'text'
    check (message_type in ('text','image','pdf','quotation_request','quotation_response','payment_request','system')),
  text text not null default '',
  content text not null default '',
  attachment_path text,
  attachment_name text,
  attachment_mime_type text,
  attachment_size bigint,
  metadata jsonb not null default '{}'::jsonb,
  quotation_id text,
  delivery_status text not null default 'sent' check (delivery_status in ('sent','delivered','read')),
  read_at timestamptz,
  timestamp timestamptz not null default now(),
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz
);
create index if not exists new_biz_msg_conv_idx on public.new_business_messages (conversation_id, timestamp desc);

create or replace function public.new_chat_is_participant(p_conversation_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.new_business_conversations c
                 where c.id = p_conversation_id
                   and (select auth.uid()) in (c.manufacturer_user_id, c.supplier_user_id));
$$;
revoke all on function public.new_chat_is_participant(text) from public, anon;
grant execute on function public.new_chat_is_participant(text) to authenticated, service_role;

create or replace function public.new_conversation_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_m record; v_s record; v_status text;
begin
  if tg_op = 'INSERT' then
    new.id := public.new_mfg_short_id('conv');
    if not public.new_mfg_internal() then
      if auth.uid() is null or auth.uid() not in (new.manufacturer_user_id, new.supplier_user_id) then
        raise exception 'You must be a participant of the conversation.' using errcode = '42501';
      end if;
    end if;
    if new.manufacturer_user_id = new.supplier_user_id then
      raise exception 'Invalid participants.' using errcode = '42501';
    end if;
    select * into v_m from public.new_mfg_manufacturer_info(new.manufacturer_user_id);
    select * into v_s from public.new_mfg_supplier_info(new.supplier_user_id);
    if not coalesce(v_m.approved, false) then
      raise exception 'Business chat requires an approved manufacturer account.' using errcode = '42501';
    end if;
    if not coalesce(v_s.approved, false) then
      raise exception 'Business chat requires an approved supplier account.' using errcode = '42501';
    end if;
    new.manufacturer_name := v_m.company_name; new.manufacturer_verified := true;
    new.supplier_name := v_s.org_name; new.supplier_verified := true;
    new.supplier_city := coalesce(nullif(new.supplier_city, ''), v_s.city);
    new.supplier_state := coalesce(nullif(new.supplier_state, ''), v_s.state);
    new.request_id := coalesce(nullif(btrim(new.request_id), ''), 'DIRECT');
    new.is_direct_chat := new.request_id = 'DIRECT';
    new.conversation_status := 'active';
    new.manufacturer_unread_count := 0; new.supplier_unread_count := 0;
    new.last_message_id := null; new.last_message_preview := ''; new.last_message_at := null;
    new.created_at := now(); new.updated_at := now();
    return new;
  end if;
  if not public.new_mfg_internal() then
    v_status := new.conversation_status;
    new := old;
    new.conversation_status := v_status;
  end if;
  new.updated_at := now();
  return new;
end; $$;
drop trigger if exists new_conversation_guard on public.new_business_conversations;
create trigger new_conversation_guard before insert or update on public.new_business_conversations
  for each row execute function public.new_conversation_guard();

create or replace function public.new_chat_preview(p_type text, p_content text, p_name text)
returns text language sql immutable set search_path = '' as $$
  select left(case p_type
    when 'image' then '📷 ' || coalesce(nullif(p_content, ''), 'Photo')
    when 'pdf' then '📄 ' || coalesce(nullif(p_name, ''), 'Document')
    when 'quotation_request' then 'Quotation request: ' || coalesce(p_content, '')
    when 'quotation_response' then 'Quotation: ' || coalesce(p_content, '')
    when 'payment_request' then '💳 ' || coalesce(p_content, 'Payment request')
    else coalesce(p_content, '') end, 160);
$$;

create or replace function public.new_message_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.new_business_conversations%rowtype; q record; v_uid uuid := auth.uid();
begin
  if tg_op = 'UPDATE' then
    if not public.new_mfg_internal() then
      raise exception 'Messages are immutable.' using errcode = '42501';
    end if;
    return new;
  end if;

  new.id := public.new_mfg_short_id('msg');
  new.content := btrim(coalesce(nullif(new.content, ''), new.text, ''));
  new.text := new.content;
  new.created_at := now();
  new.timestamp := now();
  new.read_at := null;
  new.delivery_status := 'sent';
  new.edited_at := null; new.deleted_at := null;
  if length(new.content) > 4000 then raise exception 'Message is too long (max 4000 characters).'; end if;

  select * into c from public.new_business_conversations where id = new.conversation_id;
  if not found then raise exception 'Conversation not found.'; end if;

  if public.new_mfg_internal() then
    return new;
  end if;

  if v_uid is null or v_uid not in (c.manufacturer_user_id, c.supplier_user_id) then
    raise exception 'Forbidden: you are not a participant in this conversation.' using errcode = '42501';
  end if;
  new.sender_id := v_uid;
  new.sender_role := case when v_uid = c.manufacturer_user_id then 'manufacturer' else 'supplier' end;
  -- cards that represent money or system events are created only server-side
  if new.message_type not in ('text','image','pdf','quotation_request','quotation_response') then
    raise exception 'Message type % can only be created by the server.', new.message_type using errcode = '42501';
  end if;
  new.metadata := coalesce(new.metadata, '{}'::jsonb) - 'cardType' - 'paymentRequestId' - 'verified' - 'paid';
  if new.message_type = 'text' and new.content = '' then
    raise exception 'Message text is required.';
  end if;
  if new.message_type in ('image','pdf') then
    if new.attachment_path is null or split_part(new.attachment_path, '/', 1) <> c.id then
      raise exception 'Attachment must be stored in this conversation''s private folder.' using errcode = '42501';
    end if;
    if new.message_type = 'image' and coalesce(new.attachment_mime_type, '') not in ('image/jpeg','image/png','image/webp','image/jpg') then
      raise exception 'Only JPEG, PNG or WEBP images are allowed.';
    end if;
    if new.message_type = 'pdf' and coalesce(new.attachment_mime_type, '') <> 'application/pdf' then
      raise exception 'Only PDF documents are allowed.';
    end if;
    if coalesce(new.attachment_size, 0) > (case when new.message_type = 'pdf' then 26214400 else 10485760 end) then
      raise exception 'Attachment is too large.';
    end if;
  else
    new.attachment_path := null; new.attachment_name := null; new.attachment_mime_type := null; new.attachment_size := null;
  end if;
  if new.message_type in ('quotation_request','quotation_response') then
    select id, conversation_id into q from public.new_business_chat_quotations where id = new.quotation_id;
    if not found or q.conversation_id <> c.id then
      raise exception 'Quotation does not belong to this conversation.' using errcode = '42501';
    end if;
  else
    new.quotation_id := null;
  end if;
  return new;
end; $$;
drop trigger if exists new_message_guard on public.new_business_messages;
create trigger new_message_guard before insert or update on public.new_business_messages
  for each row execute function public.new_message_guard();

create or replace function public.new_message_after_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; c public.new_business_conversations%rowtype; v_to uuid; v_role text; v_from text;
begin
v_prev_int := public.new_mfg_begin_internal();
  update public.new_business_conversations
     set last_message_id = new.id,
         last_message_preview = public.new_chat_preview(new.message_type, new.content, new.attachment_name),
         last_message_at = new.created_at,
         conversation_status = 'active',
         manufacturer_unread_count = manufacturer_unread_count + case when new.sender_role <> 'manufacturer' then 1 else 0 end,
         supplier_unread_count = supplier_unread_count + case when new.sender_role <> 'supplier' then 1 else 0 end
   where id = new.conversation_id returning * into c;
  if new.sender_role = 'manufacturer' then
    v_to := c.supplier_user_id; v_role := 'supplier'; v_from := c.manufacturer_name;
  elsif new.sender_role = 'supplier' then
    v_to := c.manufacturer_user_id; v_role := 'manufacturer'; v_from := c.supplier_name;
  end if;
  if v_to is not null then
    perform public.new_notify(v_to, v_role, 'BUSINESS_CHAT', 'Message from ' || v_from,
      public.new_chat_preview(new.message_type, new.content, new.attachment_name),
      'chatbubbles-outline',
      case when v_role = 'manufacturer' then '/manufacturer/newBusinessChat?conversationId=' || c.id
           else '/supplier/newSupplierChatInbox?conversationId=' || c.id end,
      null, 'chat:' || new.id);
  end if;
  perform public.new_mfg_end_internal(v_prev_int); return null;
end; $$;
drop trigger if exists new_message_after_insert on public.new_business_messages;
create trigger new_message_after_insert after insert on public.new_business_messages
  for each row execute function public.new_message_after_insert();

-- read receipts / unread counters
create or replace function public.new_chat_mark_read(p_conversation_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; c public.new_business_conversations%rowtype; v_uid uuid := auth.uid(); v_role text; v_n int;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into c from public.new_business_conversations where id = p_conversation_id;
  if not found or v_uid is null or v_uid not in (c.manufacturer_user_id, c.supplier_user_id) then
    raise exception 'Forbidden: you are not a participant in this conversation.' using errcode = '42501';
  end if;
  v_role := case when v_uid = c.manufacturer_user_id then 'manufacturer' else 'supplier' end;
  update public.new_business_messages
     set delivery_status = 'read', read_at = now()
   where conversation_id = c.id and sender_role <> v_role and delivery_status <> 'read';
  get diagnostics v_n = row_count;
  update public.new_business_conversations
     set manufacturer_unread_count = case when v_role = 'manufacturer' then 0 else manufacturer_unread_count end,
         supplier_unread_count = case when v_role = 'supplier' then 0 else supplier_unread_count end
   where id = c.id;
  perform public.new_mfg_end_internal(v_prev_int); return jsonb_build_object('ok', true, 'marked', v_n);
end; $$;

create or replace function public.new_chat_unread_total()
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when c.manufacturer_user_id = (select auth.uid()) then c.manufacturer_unread_count
                           else c.supplier_unread_count end), 0)::int
  from public.new_business_conversations c
  where (select auth.uid()) in (c.manufacturer_user_id, c.supplier_user_id);
$$;

-- Supplier directory for "contact supplier" (approved suppliers + their active listings only)
create or replace function public.new_supplier_directory(p_search text default '')
returns table (supplier_user_id uuid, supplier_name text, city text, state text, supplier_type text,
               active_listings bigint, ingredient_names text[])
language sql stable security definer set search_path = '' as $$
  select s.id, coalesce(nullif(s.org_name, ''), 'Verified Supplier'), coalesce(s.city, ''), coalesce(s.state, ''),
         coalesce(s.supplier_type, ''),
         count(i.id) filter (where i.is_active),
         coalesce(array_agg(distinct i.ingredient_name) filter (where i.is_active), '{}')
  from public.supplier_profiles s
  left join public.new_supplier_ingredients i on i.supplier_user_id = s.id
  where s.verification_status = 'APPROVED'
    and ((select public.is_approved_manufacturer()) or (select public.is_admin()))
    and (coalesce(p_search, '') = '' or s.org_name ilike '%' || p_search || '%'
         or s.city ilike '%' || p_search || '%' or i.ingredient_name ilike '%' || p_search || '%')
  group by s.id;
$$;

-- =====================================================================
-- 5. QUOTATIONS (formal, inside the chat)
-- =====================================================================
create table if not exists public.new_business_chat_quotations (
  id text primary key,
  conversation_id text not null references public.new_business_conversations(id) on delete cascade,
  requirement_id text,
  open_request_id uuid,
  manufacturer_user_id uuid not null,
  supplier_user_id uuid not null,
  material_name text not null check (length(btrim(material_name)) between 2 and 120),
  required_quantity numeric(14,3) not null check (required_quantity > 0),
  unit text not null default 'kg',
  required_grade text not null default 'Grade A',
  expected_price numeric(12,2) check (expected_price is null or expected_price > 0),
  purchase_date date,
  expected_delivery_date date,
  additional_requirements text,
  spec_attachment_path text,
  spec_attachment_name text,
  spec_attachment_mime_type text,
  spec_attachment_size bigint,
  quoted_price_per_unit numeric(12,2) check (quoted_price_per_unit is null or quoted_price_per_unit > 0),
  available_quantity numeric(14,3) check (available_quantity is null or available_quantity > 0),
  quoted_grade text,
  delivery_commitment text,
  additional_terms text,
  quote_pdf_path text,
  quote_pdf_name text,
  quote_pdf_mime_type text,
  quote_pdf_size bigint,
  status text not null default 'Sent'
    check (status in ('Draft','Sent','Viewed','Quoted','Negotiating','Accepted','Rejected','Expired')),
  linked_purchase_order_id uuid,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  responded_at timestamptz,
  decided_at timestamptz
);
create index if not exists new_biz_quotes_conv_idx on public.new_business_chat_quotations (conversation_id, created_at desc);

-- =====================================================================
-- 6. PURCHASE ORDERS (shared by manufacturer + supplier)
-- =====================================================================
create sequence if not exists public.new_purchase_order_seq start 100001;

create table if not exists public.new_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_number text not null unique default ('PP-PO-' || nextval('public.new_purchase_order_seq')::text),
  manufacturer_user_id uuid not null references auth.users(id),
  manufacturer_name text not null default '',
  supplier_user_id uuid not null references auth.users(id),
  supplier_name text not null default '',
  conversation_id text references public.new_business_conversations(id) on delete set null,
  quotation_id text unique references public.new_business_chat_quotations(id) on delete set null,
  requirement_id uuid references public.new_manufacturer_requirements(id) on delete set null,
  open_request_id uuid references public.new_open_requests(id) on delete set null,
  open_request_offer_id uuid references public.new_open_request_offers(id) on delete set null,
  material_name text not null,
  quality_grade text not null default '',
  quantity numeric(14,3) not null check (quantity > 0),
  unit text not null default 'kg',
  price_per_unit numeric(12,2) not null check (price_per_unit > 0),
  total_amount numeric(14,2) not null check (total_amount > 0),
  payment_terms text not null default 'PREPAID' check (payment_terms in ('PREPAID','CREDIT')),
  credit_days integer check (credit_days is null or credit_days between 1 and 180),
  payment_status text not null default 'UNPAID' check (payment_status in ('UNPAID','PAID','CREDIT')),
  status text not null default 'AWAITING_PAYMENT'
    check (status in ('AWAITING_PAYMENT','CONFIRMED','DISPATCHED','PARTIALLY_RECEIVED','RECEIVED','CLOSED','CANCELLED')),
  expected_delivery_date date,
  delivery_location text not null default '',
  dispatch_reference text,
  received_quantity numeric(14,3) not null default 0 check (received_quantity >= 0),
  accepted_quantity numeric(14,3) not null default 0 check (accepted_quantity >= 0),
  rejected_quantity numeric(14,3) not null default 0 check (rejected_quantity >= 0),
  confirmed_at timestamptz,
  paid_at timestamptz,
  dispatched_at timestamptz,
  closed_at timestamptz,
  cancelled_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_po_mfg_idx on public.new_purchase_orders (manufacturer_user_id, created_at desc);
create index if not exists new_po_sup_idx on public.new_purchase_orders (supplier_user_id, created_at desc);

create table if not exists public.new_purchase_order_history (
  id bigserial primary key,
  purchase_order_id uuid not null references public.new_purchase_orders(id) on delete cascade,
  from_status text,
  to_status text not null,
  actor_user_id uuid,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists new_po_history_idx on public.new_purchase_order_history (purchase_order_id, created_at);

create or replace function public.new_po_history_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.new_purchase_order_history (purchase_order_id, from_status, to_status, actor_user_id, note)
    values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status, auth.uid(),
            coalesce(nullif(current_setting('app.new_po_note', true), ''), ''));
    perform public.new_notify(new.manufacturer_user_id, 'manufacturer', 'PURCHASE_ORDER',
      'PO ' || new.po_number || ' ' || replace(lower(new.status), '_', ' '),
      new.material_name || ' · ' || new.quantity || ' ' || new.unit || ' · Rs. ' || new.total_amount,
      'document-text-outline', '/manufacturer/newPurchaseOrders', null, 'po:' || new.id || ':' || new.status);
    perform public.new_notify(new.supplier_user_id, 'supplier', 'PURCHASE_ORDER',
      'PO ' || new.po_number || ' ' || replace(lower(new.status), '_', ' '),
      new.material_name || ' · ' || new.quantity || ' ' || new.unit || ' · Rs. ' || new.total_amount,
      'document-text-outline', '/supplier/order/' || new.id, null, 'po:' || new.id || ':' || new.status);
  end if;
  return null;
end; $$;
drop trigger if exists new_po_history_trigger on public.new_purchase_orders;
create trigger new_po_history_trigger after insert or update on public.new_purchase_orders
  for each row execute function public.new_po_history_trigger();
drop trigger if exists new_po_touch on public.new_purchase_orders;
create trigger new_po_touch before update on public.new_purchase_orders
  for each row execute function public.new_mfg_touch_updated_at();

alter table public.new_purchase_orders enable row level security;
alter table public.new_purchase_order_history enable row level security;
drop policy if exists po_party_read on public.new_purchase_orders;
create policy po_party_read on public.new_purchase_orders for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or supplier_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists po_history_party_read on public.new_purchase_order_history;
create policy po_history_party_read on public.new_purchase_order_history for select to authenticated
  using (exists (select 1 from public.new_purchase_orders p where p.id = purchase_order_id
                 and ((select auth.uid()) in (p.manufacturer_user_id, p.supplier_user_id) or (select public.is_admin()))));
grant select on public.new_purchase_orders, public.new_purchase_order_history to authenticated;
grant all on public.new_purchase_orders, public.new_purchase_order_history to service_role;
grant usage, select on sequence public.new_purchase_order_seq to service_role;
grant usage, select on sequence public.new_purchase_order_history_id_seq to service_role;

-- Internal: create PO from an accepted quotation
create or replace function public.new_po_from_quotation(p_quotation_id text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare q public.new_business_chat_quotations%rowtype; c public.new_business_conversations%rowtype;
        v_po uuid; v_qty numeric; v_req uuid; v_offer uuid;
begin
  select * into q from public.new_business_chat_quotations where id = p_quotation_id;
  select * into c from public.new_business_conversations where id = q.conversation_id;
  if q.quoted_price_per_unit is null then raise exception 'Quotation has no price.'; end if;
  v_qty := least(q.required_quantity, coalesce(q.available_quantity, q.required_quantity));
  begin v_req := nullif(q.requirement_id, '')::uuid; exception when others then v_req := null; end;
  if v_req is not null and not exists (select 1 from public.new_manufacturer_requirements where id = v_req) then v_req := null; end if;
  select o.id into v_offer from public.new_open_request_offers o
   where o.request_id = q.open_request_id and o.supplier_user_id = q.supplier_user_id and o.status in ('submitted','accepted') limit 1;
  perform set_config('app.new_po_note', 'Created from accepted quotation ' || q.id, true);
  insert into public.new_purchase_orders (manufacturer_user_id, manufacturer_name, supplier_user_id, supplier_name,
    conversation_id, quotation_id, requirement_id, open_request_id, open_request_offer_id, material_name, quality_grade,
    quantity, unit, price_per_unit, total_amount, expected_delivery_date, delivery_location)
  values (q.manufacturer_user_id, c.manufacturer_name, q.supplier_user_id, c.supplier_name,
    q.conversation_id, q.id, v_req, q.open_request_id, v_offer, q.material_name, coalesce(q.quoted_grade, q.required_grade, ''),
    v_qty, q.unit, q.quoted_price_per_unit, round(v_qty * q.quoted_price_per_unit, 2), q.expected_delivery_date, c.delivery_location)
  returning id into v_po;
  perform set_config('app.new_po_note', '', true);
  return v_po;
end; $$;
revoke all on function public.new_po_from_quotation(text) from public, anon, authenticated;

-- Quotation guard: identity + status machine (mirrors services/newBusinessChatRules.ts)
create or replace function public.new_quotation_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.new_business_conversations%rowtype; v_uid uuid := auth.uid(); v_role text;
begin
  if tg_op = 'INSERT' then
    new.id := public.new_mfg_short_id('quo');
    select * into c from public.new_business_conversations where id = new.conversation_id;
    if not found then raise exception 'Conversation not found.'; end if;
    new.manufacturer_user_id := c.manufacturer_user_id;
    new.supplier_user_id := c.supplier_user_id;
    new.linked_purchase_order_id := null;
    new.created_at := now(); new.updated_at := now(); new.decided_at := null;
    if public.new_mfg_internal() then return new; end if;
    if v_uid is null or v_uid not in (c.manufacturer_user_id, c.supplier_user_id) then
      raise exception 'Conversation not found or unauthorized.' using errcode = '42501';
    end if;
    if v_uid = c.manufacturer_user_id then
      if new.status not in ('Draft','Sent') then new.status := 'Sent'; end if;
      new.quoted_price_per_unit := null; new.available_quantity := null; new.quoted_grade := null;
      new.delivery_commitment := null; new.additional_terms := null; new.responded_at := null;
      new.quote_pdf_path := null; new.quote_pdf_name := null; new.quote_pdf_mime_type := null; new.quote_pdf_size := null;
    else
      -- supplier sends a formal quotation directly
      if new.quoted_price_per_unit is null or new.available_quantity is null then
        raise exception 'A formal quotation needs a price per unit and available quantity.';
      end if;
      new.status := 'Quoted';
      new.responded_at := now();
      new.expires_at := coalesce(new.expires_at, now() + interval '15 days');
    end if;
    if new.spec_attachment_path is not null and split_part(new.spec_attachment_path, '/', 1) <> c.id then
      raise exception 'Attachment must be in this conversation''s folder.' using errcode = '42501';
    end if;
    if new.quote_pdf_path is not null and split_part(new.quote_pdf_path, '/', 1) <> c.id then
      raise exception 'Attachment must be in this conversation''s folder.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.id <> old.id or new.conversation_id <> old.conversation_id
     or new.manufacturer_user_id <> old.manufacturer_user_id or new.supplier_user_id <> old.supplier_user_id
     or new.linked_purchase_order_id is distinct from old.linked_purchase_order_id and not public.new_mfg_internal() then
    raise exception 'Protected quotation fields cannot be changed.' using errcode = '42501';
  end if;
  new.updated_at := now();
  if public.new_mfg_internal() then return new; end if;

  if v_uid = old.manufacturer_user_id then v_role := 'manufacturer';
  elsif v_uid = old.supplier_user_id then v_role := 'supplier';
  else raise exception 'Forbidden.' using errcode = '42501'; end if;

  if old.status in ('Accepted','Rejected','Expired') then
    raise exception 'Quotation is already in final status "%" and cannot be changed.', old.status;
  end if;

  -- field ownership
  if v_role = 'manufacturer' then
    if new.quoted_price_per_unit is distinct from old.quoted_price_per_unit
       or new.available_quantity is distinct from old.available_quantity
       or new.quoted_grade is distinct from old.quoted_grade
       or new.delivery_commitment is distinct from old.delivery_commitment
       or new.additional_terms is distinct from old.additional_terms
       or new.quote_pdf_path is distinct from old.quote_pdf_path then
      raise exception 'Only the supplier can change quoted terms.' using errcode = '42501';
    end if;
    if old.status <> 'Draft' and (new.material_name <> old.material_name or new.required_quantity <> old.required_quantity
       or new.unit <> old.unit or new.expected_price is distinct from old.expected_price) then
      raise exception 'Request details are locked after the quotation request is sent.';
    end if;
  else
    if new.material_name <> old.material_name or new.required_quantity <> old.required_quantity
       or new.unit <> old.unit or new.required_grade <> old.required_grade
       or new.expected_price is distinct from old.expected_price then
      raise exception 'Only the manufacturer can change request details.' using errcode = '42501';
    end if;
    if (new.quoted_price_per_unit is distinct from old.quoted_price_per_unit
        or new.available_quantity is distinct from old.available_quantity) and new.status <> 'Quoted' then
      raise exception 'Submit quoted terms with status Quoted.';
    end if;
  end if;

  if new.status is distinct from old.status then
    if new.status = 'Sent' then
      if not (v_role = 'manufacturer' and old.status = 'Draft') then raise exception 'Cannot send quotation from "%".', old.status; end if;
    elsif new.status = 'Viewed' then
      if v_role <> 'supplier' then raise exception 'Only the supplier marks a received quotation request as Viewed.' using errcode = '42501'; end if;
      if old.status <> 'Sent' then raise exception 'Cannot mark quotation Viewed from "%".', old.status; end if;
    elsif new.status = 'Quoted' then
      if v_role <> 'supplier' then raise exception 'Only the supplier can submit a quotation price response.' using errcode = '42501'; end if;
      if old.status not in ('Sent','Viewed','Quoted','Negotiating') then raise exception 'Cannot submit quote from status "%".', old.status; end if;
    elsif new.status = 'Negotiating' then
      if old.status not in ('Sent','Viewed','Quoted','Negotiating') then raise exception 'Cannot negotiate quotation from status "%".', old.status; end if;
    elsif new.status = 'Accepted' then
      if v_role <> 'manufacturer' then raise exception 'Only the manufacturer can accept a supplier quotation.' using errcode = '42501'; end if;
      if old.status not in ('Quoted','Negotiating') or old.quoted_price_per_unit is null then
        raise exception 'Supplier must submit a quotation before the manufacturer can accept it.';
      end if;
      if old.expires_at is not null and old.expires_at < now() then
        raise exception 'This quotation has expired.';
      end if;
      new.decided_at := now();
    elsif new.status = 'Rejected' then
      new.decided_at := now();
    elsif new.status = 'Expired' then
      raise exception 'Quotations expire automatically.' using errcode = '42501';
    end if;
  elsif new.status = 'Quoted' and v_role = 'supplier' then
    null;
  elsif old.status <> 'Draft' then
    -- no-op edits allowed only for draft owners
    null;
  end if;

  if new.status = 'Quoted' and v_role = 'supplier' then
    if new.quoted_price_per_unit is null or new.available_quantity is null then
      raise exception 'A quotation needs a price per unit and available quantity.';
    end if;
    new.responded_at := now();
    new.expires_at := now() + interval '15 days';
    if new.quote_pdf_path is not null and split_part(new.quote_pdf_path, '/', 1) <> old.conversation_id then
      raise exception 'Attachment must be in this conversation''s folder.' using errcode = '42501';
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists new_quotation_guard on public.new_business_chat_quotations;
create trigger new_quotation_guard before insert or update on public.new_business_chat_quotations
  for each row execute function public.new_quotation_guard();

create or replace function public.new_quotation_after()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; v_po uuid; v_po_number text; c public.new_business_conversations%rowtype;
begin
v_prev_int := public.new_mfg_begin_internal();
  if tg_op = 'UPDATE' and new.status = 'Accepted' and old.status <> 'Accepted' then
    v_po := public.new_po_from_quotation(new.id);
    update public.new_business_chat_quotations set linked_purchase_order_id = v_po where id = new.id;
    select po_number into v_po_number from public.new_purchase_orders where id = v_po;
    -- other open quotations for the same open request lose
    if new.open_request_id is not null then
      update public.new_open_requests set status = 'accepted', purchase_order_id = v_po where id = new.open_request_id
        and status in ('open','offers_received');
    end if;
    if nullif(new.requirement_id, '') is not null then
      begin
        update public.new_manufacturer_requirements set status = case when status in ('pending','in_discussion') then 'in_discussion' else status end
         where id = new.requirement_id::uuid;
      exception when invalid_text_representation then null; end;
    end if;
    insert into public.new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata, quotation_id)
    values ('x', new.conversation_id, new.manufacturer_user_id, 'system', 'system',
      'Quotation accepted. Purchase order ' || v_po_number || ' created — awaiting payment or credit terms.',
      jsonb_build_object('purchaseOrderId', v_po, 'poNumber', v_po_number, 'event', 'po_created'), new.id);
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    select * into c from public.new_business_conversations where id = new.conversation_id;
    if new.status in ('Quoted','Rejected','Negotiating') then
      perform public.new_notify(
        case when new.status = 'Quoted' then new.manufacturer_user_id
             when auth.uid() = new.manufacturer_user_id then new.supplier_user_id else new.manufacturer_user_id end,
        case when new.status = 'Quoted' or auth.uid() <> new.manufacturer_user_id then 'manufacturer' else 'supplier' end,
        'QUOTATION', 'Quotation ' || lower(new.status), new.material_name || ' · ' || new.required_quantity || ' ' || new.unit,
        'pricetag-outline',
        case when new.status = 'Quoted' or auth.uid() <> new.manufacturer_user_id
             then '/manufacturer/newBusinessChat?conversationId=' || new.conversation_id
             else '/supplier/newSupplierChatInbox?conversationId=' || new.conversation_id end,
        null, 'quo:' || new.id || ':' || new.status || ':' || extract(epoch from now())::bigint);
    end if;
  elsif tg_op = 'INSERT' and new.status in ('Sent','Quoted') then
    perform public.new_notify(case when new.status = 'Sent' then new.supplier_user_id else new.manufacturer_user_id end,
      case when new.status = 'Sent' then 'supplier' else 'manufacturer' end, 'QUOTATION',
      case when new.status = 'Sent' then 'Quotation requested' else 'Quotation received' end,
      new.material_name || ' · ' || new.required_quantity || ' ' || new.unit, 'pricetag-outline',
      case when new.status = 'Sent' then '/supplier/newSupplierChatInbox?conversationId=' || new.conversation_id
           else '/manufacturer/newBusinessChat?conversationId=' || new.conversation_id end,
      null, 'quo:' || new.id || ':' || new.status);
  end if;
  perform public.new_mfg_end_internal(v_prev_int); return null;
end; $$;
drop trigger if exists new_quotation_after on public.new_business_chat_quotations;
create trigger new_quotation_after after insert or update on public.new_business_chat_quotations
  for each row execute function public.new_quotation_after();

-- =====================================================================
-- 7. SUPPLIER PAYMENT REQUESTS (Razorpay; platform account collects)
--    Rows are written ONLY by the service role (Edge Functions that create
--    the Razorpay order server-side and verify signature / webhook).
-- =====================================================================
create table if not exists public.new_supplier_payment_requests (
  id text primary key default public.new_mfg_short_id('spr'),
  conversation_id text not null references public.new_business_conversations(id) on delete cascade,
  purchase_order_id uuid not null references public.new_purchase_orders(id) on delete cascade,
  supplier_user_id uuid not null,
  supplier_name text not null default '',
  manufacturer_user_id uuid not null,
  manufacturer_name text not null default '',
  product_name text not null default '',
  quantity numeric(14,3) not null default 0,
  unit text not null default 'kg',
  agreed_amount_inr numeric(14,2) not null check (agreed_amount_inr > 0),
  amount_paise bigint not null check (amount_paise >= 100),
  currency text not null default 'INR' check (currency = 'INR'),
  description text not null default '',
  remarks text,
  razorpay_mode text not null default 'test' check (razorpay_mode in ('test','live')),
  razorpay_order_id text not null unique,
  razorpay_payment_id text unique,
  razorpay_signature_verified boolean not null default false,
  razorpay_qr_code_id text,
  razorpay_qr_image_url text,
  payment_method text,
  status text not null default 'CREATED'
    check (status in ('CREATED','PENDING','AUTHORIZED','PAID','FAILED','CANCELLED','EXPIRED','REFUNDED')),
  failure_reason text,
  chat_message_id text,
  expires_at timestamptz,
  paid_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists new_spr_one_active_per_po on public.new_supplier_payment_requests (purchase_order_id)
  where status in ('CREATED','PENDING','AUTHORIZED','PAID');
create index if not exists new_spr_conv_idx on public.new_supplier_payment_requests (conversation_id, created_at desc);

create table if not exists public.new_supplier_payment_history (
  id bigserial primary key,
  payment_request_id text not null references public.new_supplier_payment_requests(id) on delete cascade,
  purchase_order_id uuid not null,
  conversation_id text not null,
  supplier_user_id uuid not null,
  manufacturer_user_id uuid not null,
  amount_inr numeric(14,2) not null,
  amount_paise bigint not null,
  razorpay_order_id text not null,
  razorpay_payment_id text,
  payment_status text not null,
  event_source text not null check (event_source in ('supplier_request','checkout_verify','status_reconcile','razorpay_webhook','supplier_cancel','system')),
  webhook_event_id text,
  failure_reason text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.new_supplier_payment_requests enable row level security;
alter table public.new_supplier_payment_history enable row level security;
drop policy if exists spr_party_read on public.new_supplier_payment_requests;
create policy spr_party_read on public.new_supplier_payment_requests for select to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id) or (select public.is_admin()));
drop policy if exists sph_party_read on public.new_supplier_payment_history;
create policy sph_party_read on public.new_supplier_payment_history for select to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id) or (select public.is_admin()));
grant select on public.new_supplier_payment_requests, public.new_supplier_payment_history to authenticated;
grant all on public.new_supplier_payment_requests, public.new_supplier_payment_history to service_role;
grant usage, select on sequence public.new_supplier_payment_history_id_seq to service_role;

-- Validate that a supplier may request payment for a PO (read-only; used by the Edge Function)
create or replace function public.new_b2b_payment_check(p_purchase_order_id uuid, p_supplier_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare p public.new_purchase_orders%rowtype;
begin
  select * into p from public.new_purchase_orders where id = p_purchase_order_id;
  if not found or p.supplier_user_id <> p_supplier_user_id then
    return jsonb_build_object('ok', false, 'error', 'Purchase order not found for this supplier.');
  end if;
  if p.payment_status <> 'UNPAID' or p.status <> 'AWAITING_PAYMENT' then
    return jsonb_build_object('ok', false, 'error', 'This purchase order is not awaiting payment.');
  end if;
  if exists (select 1 from public.new_supplier_payment_requests r where r.purchase_order_id = p.id
             and r.status in ('CREATED','PENDING','AUTHORIZED','PAID')) then
    return jsonb_build_object('ok', false, 'error', 'An active payment request already exists for this purchase order.');
  end if;
  return jsonb_build_object('ok', true, 'amountPaise', (round(p.total_amount * 100))::bigint,
    'amountInr', p.total_amount, 'poNumber', p.po_number, 'conversationId', p.conversation_id,
    'materialName', p.material_name, 'quantity', p.quantity, 'unit', p.unit,
    'manufacturerUserId', p.manufacturer_user_id);
end; $$;

create or replace function public.new_b2b_payment_register(
  p_purchase_order_id uuid, p_supplier_user_id uuid, p_razorpay_order_id text, p_mode text,
  p_description text default '', p_remarks text default null)
returns public.new_supplier_payment_requests
language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; p public.new_purchase_orders%rowtype; v_chk jsonb; r public.new_supplier_payment_requests%rowtype; v_msg text;
begin
v_prev_int := public.new_mfg_begin_internal();
  v_chk := public.new_b2b_payment_check(p_purchase_order_id, p_supplier_user_id);
  if not (v_chk ->> 'ok')::boolean then raise exception '%', v_chk ->> 'error'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if p.conversation_id is null then raise exception 'Purchase order has no chat conversation.'; end if;
  insert into public.new_supplier_payment_requests (conversation_id, purchase_order_id, supplier_user_id, supplier_name,
    manufacturer_user_id, manufacturer_name, product_name, quantity, unit, agreed_amount_inr, amount_paise, description,
    remarks, razorpay_mode, razorpay_order_id, status, expires_at)
  values (p.conversation_id, p.id, p.supplier_user_id, p.supplier_name, p.manufacturer_user_id, p.manufacturer_name,
    p.material_name, p.quantity, p.unit, p.total_amount, (round(p.total_amount * 100))::bigint,
    left(coalesce(nullif(p_description, ''), 'Payment for ' || p.po_number), 255), left(p_remarks, 500),
    case when p_mode = 'live' then 'live' else 'test' end, p_razorpay_order_id, 'CREATED', now() + interval '7 days')
  returning * into r;
  insert into public.new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata)
  values ('x', p.conversation_id, p.supplier_user_id, 'supplier', 'payment_request',
    'Payment request Rs. ' || p.total_amount || ' for ' || p.po_number,
    jsonb_build_object('cardType', 'payment_request', 'paymentRequestId', r.id, 'purchaseOrderId', p.id,
                       'poNumber', p.po_number, 'amountInr', p.total_amount))
  returning id into v_msg;
  update public.new_supplier_payment_requests set chat_message_id = v_msg where id = r.id returning * into r;
  insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
    manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, payment_status, event_source)
  values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
    r.amount_paise, r.razorpay_order_id, 'CREATED', 'supplier_request');
  perform public.new_mfg_end_internal(v_prev_int); return r;
end; $$;

-- Mark PAID — only after server-side signature/webhook verification (service role only). Idempotent.
create or replace function public.new_b2b_payment_mark_paid(
  p_payment_request_id text, p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise bigint,
  p_method text, p_source text, p_webhook_event_id text default null)
returns public.new_supplier_payment_requests
language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; r public.new_supplier_payment_requests%rowtype; v_po text;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into r from public.new_supplier_payment_requests where id = p_payment_request_id for update;
  if not found then raise exception 'Payment request not found.'; end if;
  if r.razorpay_order_id <> p_razorpay_order_id then raise exception 'Razorpay order mismatch.'; end if;
  if p_amount_paise is distinct from r.amount_paise then raise exception 'Paid amount does not match the payment request.'; end if;
  if r.status = 'PAID' then perform public.new_mfg_end_internal(v_prev_int); return r; end if;
  if r.status in ('CANCELLED','REFUNDED') then
    -- money arrived for a cancelled request: record it but flag for admin reconciliation
    insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
      manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, razorpay_payment_id, payment_status, event_source,
      webhook_event_id, failure_reason)
    values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
      r.amount_paise, r.razorpay_order_id, p_razorpay_payment_id, 'PAID', p_source, p_webhook_event_id,
      'Captured after request was ' || r.status || ' — needs admin reconciliation');
    perform public.new_mfg_end_internal(v_prev_int); return r;
  end if;
  update public.new_supplier_payment_requests
     set status = 'PAID', razorpay_payment_id = p_razorpay_payment_id, razorpay_signature_verified = true,
         payment_method = p_method, paid_at = now(), failure_reason = null, updated_at = now()
   where id = r.id returning * into r;
  perform set_config('app.new_po_note', 'Verified Razorpay payment ' || p_razorpay_payment_id, true);
  update public.new_purchase_orders
     set payment_status = 'PAID', paid_at = now(), status = 'CONFIRMED', confirmed_at = now(), payment_terms = 'PREPAID'
   where id = r.purchase_order_id and status = 'AWAITING_PAYMENT'
   returning po_number into v_po;
  insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
    manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, razorpay_payment_id, payment_status, event_source,
    webhook_event_id, paid_at)
  values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
    r.amount_paise, r.razorpay_order_id, p_razorpay_payment_id, 'PAID', p_source, p_webhook_event_id, now());
  insert into public.new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata)
  values ('x', r.conversation_id, r.manufacturer_user_id, 'system', 'system',
    'Payment of Rs. ' || r.agreed_amount_inr || ' verified by Razorpay. Purchase order confirmed.',
    jsonb_build_object('event', 'payment_verified', 'paymentRequestId', r.id, 'purchaseOrderId', r.purchase_order_id));
  perform public.new_mfg_end_internal(v_prev_int); return r;
end; $$;

create or replace function public.new_b2b_payment_mark_failed(
  p_payment_request_id text, p_reason text, p_cancelled_only boolean, p_source text, p_actor uuid default null)
returns public.new_supplier_payment_requests
language plpgsql security definer set search_path = '' as $$
declare r public.new_supplier_payment_requests%rowtype;
begin
  select * into r from public.new_supplier_payment_requests where id = p_payment_request_id for update;
  if not found then raise exception 'Payment request not found.'; end if;
  if p_actor is not null and p_actor not in (r.manufacturer_user_id, r.supplier_user_id) then
    raise exception 'Forbidden.' using errcode = '42501';
  end if;
  if r.status not in ('CREATED','PENDING','AUTHORIZED') then return r; end if;
  if p_cancelled_only then
    -- the manufacturer closed checkout: request stays payable
    update public.new_supplier_payment_requests set status = 'PENDING', updated_at = now() where id = r.id returning * into r;
  else
    update public.new_supplier_payment_requests set status = 'FAILED', failure_reason = left(p_reason, 300), updated_at = now()
     where id = r.id returning * into r;
  end if;
  insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
    manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, payment_status, event_source, failure_reason)
  values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
    r.amount_paise, r.razorpay_order_id, r.status, p_source, left(p_reason, 300));
  return r;
end; $$;

create or replace function public.new_b2b_payment_cancel(p_payment_request_id text, p_supplier_user_id uuid, p_reason text)
returns public.new_supplier_payment_requests
language plpgsql security definer set search_path = '' as $$
declare r public.new_supplier_payment_requests%rowtype;
begin
  select * into r from public.new_supplier_payment_requests where id = p_payment_request_id for update;
  if not found or r.supplier_user_id <> p_supplier_user_id then raise exception 'Payment request not found.' using errcode = '42501'; end if;
  if r.status not in ('CREATED','PENDING','FAILED') then raise exception 'Payment request cannot be cancelled in status %.', r.status; end if;
  update public.new_supplier_payment_requests set status = 'CANCELLED', cancelled_at = now(), failure_reason = left(p_reason, 300), updated_at = now()
   where id = r.id returning * into r;
  insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
    manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, payment_status, event_source, failure_reason)
  values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
    r.amount_paise, r.razorpay_order_id, 'CANCELLED', 'supplier_cancel', left(p_reason, 300));
  return r;
end; $$;

revoke all on function public.new_b2b_payment_check(uuid, uuid) from public, anon, authenticated;
revoke all on function public.new_b2b_payment_register(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.new_b2b_payment_mark_paid(text, text, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.new_b2b_payment_mark_failed(text, text, boolean, text, uuid) from public, anon, authenticated;
revoke all on function public.new_b2b_payment_cancel(text, uuid, text) from public, anon, authenticated;
grant execute on function public.new_b2b_payment_check(uuid, uuid) to service_role;
grant execute on function public.new_b2b_payment_register(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.new_b2b_payment_mark_paid(text, text, text, bigint, text, text, text) to service_role;
grant execute on function public.new_b2b_payment_mark_failed(text, text, boolean, text, uuid) to service_role;
grant execute on function public.new_b2b_payment_cancel(text, uuid, text) to service_role;

-- =====================================================================
-- 8. PO actions (supplier credit terms / dispatch, cancel, close)
-- =====================================================================
create or replace function public.new_po_grant_credit(p_purchase_order_id uuid, p_credit_days integer, p_note text default '')
returns public.new_purchase_orders language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; p public.new_purchase_orders%rowtype;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> auth.uid() then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  if p.status <> 'AWAITING_PAYMENT' or p.payment_status <> 'UNPAID' then raise exception 'Credit terms can only be granted while awaiting payment.'; end if;
  if exists (select 1 from public.new_supplier_payment_requests r where r.purchase_order_id = p.id and r.status in ('CREATED','PENDING','AUTHORIZED')) then
    raise exception 'Cancel the open payment request before granting credit terms.';
  end if;
  if p_credit_days is null or p_credit_days < 1 or p_credit_days > 180 then raise exception 'Credit days must be 1–180.'; end if;
  perform set_config('app.new_po_note', 'Supplier granted ' || p_credit_days || ' days credit. ' || left(coalesce(p_note, ''), 200), true);
  update public.new_purchase_orders set payment_terms = 'CREDIT', credit_days = p_credit_days, payment_status = 'CREDIT',
         status = 'CONFIRMED', confirmed_at = now()
   where id = p.id returning * into p;
  if p.conversation_id is not null then
    insert into public.new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata)
    values ('x', p.conversation_id, p.supplier_user_id, 'system', 'system',
      'Supplier confirmed ' || p.po_number || ' on ' || p_credit_days || '-day credit terms.',
      jsonb_build_object('event', 'credit_terms', 'purchaseOrderId', p.id));
  end if;
  perform public.new_mfg_end_internal(v_prev_int); return p;
end; $$;

create or replace function public.new_po_update_status(p_purchase_order_id uuid, p_status text, p_note text default '',
  p_dispatch_reference text default null)
returns public.new_purchase_orders language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); v_ok boolean := false;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or v_uid not in (p.manufacturer_user_id, p.supplier_user_id) then
    raise exception 'Purchase order not found.' using errcode = '42501';
  end if;
  if p_status = 'DISPATCHED' then
    v_ok := v_uid = p.supplier_user_id and p.status in ('CONFIRMED','PARTIALLY_RECEIVED');
    if v_ok and coalesce(btrim(p_dispatch_reference), '') = '' then raise exception 'Dispatch reference (vehicle / LR / courier) is required.'; end if;
  elsif p_status = 'CANCELLED' then
    v_ok := (p.status = 'AWAITING_PAYMENT' and p.payment_status = 'UNPAID')
         or (p.status = 'CONFIRMED' and p.payment_status = 'CREDIT' and p.received_quantity = 0);
    if v_ok and exists (select 1 from public.new_supplier_payment_requests r where r.purchase_order_id = p.id
                        and r.status in ('CREATED','PENDING','AUTHORIZED')) then
      raise exception 'An open payment request exists; cancel it first.';
    end if;
    if v_ok and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'A cancellation reason is required.'; end if;
  elsif p_status = 'CLOSED' then
    v_ok := v_uid = p.manufacturer_user_id and p.status in ('PARTIALLY_RECEIVED','RECEIVED');
  end if;
  if not v_ok then raise exception 'Purchase order cannot move from % to % by you.', p.status, p_status; end if;

  perform set_config('app.new_po_note', left(coalesce(p_note, ''), 300), true);
  update public.new_purchase_orders
     set status = p_status,
         dispatch_reference = coalesce(nullif(btrim(p_dispatch_reference), ''), dispatch_reference),
         dispatched_at = case when p_status = 'DISPATCHED' then now() else dispatched_at end,
         closed_at = case when p_status = 'CLOSED' then now() else closed_at end,
         cancelled_reason = case when p_status = 'CANCELLED' then left(p_note, 300) else cancelled_reason end
   where id = p.id returning * into p;

  -- release supplier listing reservation on cancel / settle on close
  if p.requirement_id is not null and p_status in ('CANCELLED','CLOSED') then
    perform public.new_requirement_settle(p.requirement_id, case when p_status = 'CANCELLED' then 'cancel' else 'fulfill' end);
  end if;
  if p.open_request_id is not null and p_status = 'CLOSED' then
    update public.new_open_requests set status = 'closed' where id = p.open_request_id and status = 'accepted';
  end if;
  perform public.new_mfg_end_internal(v_prev_int); return p;
end; $$;

-- internal: settle a direct requirement's supplier stock reservation
create or replace function public.new_requirement_settle(p_requirement_id uuid, p_action text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; r public.new_manufacturer_requirements%rowtype;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into r from public.new_manufacturer_requirements where id = p_requirement_id for update;
  if not found or r.status not in ('pending','in_discussion','confirmed') then perform public.new_mfg_end_internal(v_prev_int); return; end if;
  perform set_config('app.new_stock_ref', r.id::text, true);
  if r.reserved_quantity_kg > 0 then
    if p_action = 'cancel' then
      perform set_config('app.new_stock_change_type', 'RELEASED', true);
      update public.new_supplier_ingredients set available_quantity_kg = available_quantity_kg + r.reserved_quantity_kg,
             reserved_quantity_kg = greatest(0, reserved_quantity_kg - r.reserved_quantity_kg) where id = r.ingredient_listing_id;
    else
      perform set_config('app.new_stock_change_type', 'SOLD', true);
      update public.new_supplier_ingredients set reserved_quantity_kg = greatest(0, reserved_quantity_kg - r.reserved_quantity_kg),
             sold_quantity_kg = sold_quantity_kg + r.reserved_quantity_kg where id = r.ingredient_listing_id;
    end if;
  end if;
  perform set_config('app.new_stock_change_type', '', true);
  update public.new_manufacturer_requirements
     set status = case when p_action = 'cancel' then 'cancelled' else 'fulfilled' end, reserved_quantity_kg = 0
   where id = r.id;
perform public.new_mfg_end_internal(v_prev_int);
end; $$;
revoke all on function public.new_requirement_settle(uuid, text) from public, anon, authenticated;

-- Accept an open-request offer → conversation + accepted quotation → PO
create or replace function public.new_accept_open_request_offer(p_offer_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; o public.new_open_request_offers%rowtype; r public.new_open_requests%rowtype;
        v_conv text; v_quo text; v_po uuid;
begin
v_prev_int := public.new_mfg_begin_internal();
  select * into o from public.new_open_request_offers where id = p_offer_id for update;
  if not found then raise exception 'Offer not found.'; end if;
  select * into r from public.new_open_requests where id = o.request_id for update;
  if r.manufacturer_user_id <> auth.uid() then raise exception 'Offer not found.' using errcode = '42501'; end if;
  if not public.is_approved_manufacturer() then raise exception 'Approved manufacturer account required.' using errcode = '42501'; end if;
  if r.status not in ('open','offers_received') or o.status <> 'submitted' then
    raise exception 'This offer can no longer be accepted.';
  end if;
  select id into v_conv from public.new_business_conversations
   where manufacturer_user_id = r.manufacturer_user_id and supplier_user_id = o.supplier_user_id and request_id = 'OR-' || r.id;
  if v_conv is null then
    insert into public.new_business_conversations (id, manufacturer_user_id, supplier_user_id, request_id, ingredient_name,
      required_quantity, unit, delivery_location, open_request_id, desired_delivery_date)
    values ('x', r.manufacturer_user_id, o.supplier_user_id, 'OR-' || r.id, r.ingredient_name, r.required_quantity, r.unit,
      r.delivery_location, r.id, r.required_delivery_date)
    returning id into v_conv;
  end if;
  insert into public.new_business_chat_quotations (id, conversation_id, open_request_id, manufacturer_user_id, supplier_user_id,
    material_name, required_quantity, unit, required_grade, expected_price, expected_delivery_date, additional_requirements,
    quoted_price_per_unit, available_quantity, quoted_grade, delivery_commitment, additional_terms, status, responded_at)
  values ('x', v_conv, r.id, r.manufacturer_user_id, o.supplier_user_id, r.ingredient_name, r.required_quantity, r.unit,
    coalesce(r.quality_grade, ''), r.maximum_expected_price, r.required_delivery_date, r.specifications,
    o.offered_price, o.offered_quantity, r.quality_grade, case when o.offered_delivery_date is not null then 'By ' || o.offered_delivery_date end,
    nullif(o.supplier_message, ''), 'Quoted', o.created_at)
  returning id into v_quo;
  update public.new_open_request_offers set status = 'accepted', conversation_id = v_conv where id = o.id;
  update public.new_open_request_offers set status = 'rejected' where request_id = r.id and id <> o.id and status = 'submitted';
  -- accepting the quotation creates the PO (same pathway as chat quotations)
  perform set_config('app.new_mfg_internal', '', true);
  update public.new_business_chat_quotations set status = 'Accepted' where id = v_quo;
  perform set_config('app.new_mfg_internal', 'on', true);
  select linked_purchase_order_id into v_po from public.new_business_chat_quotations where id = v_quo;
  update public.new_open_requests set status = 'accepted', accepted_offer_id = o.id, purchase_order_id = v_po where id = r.id;
  perform public.new_notify(o.supplier_user_id, 'supplier', 'OPEN_REQUEST_OFFER', 'Your offer was accepted',
    r.manufacturer_name || ' accepted your offer for ' || r.ingredient_name, 'checkmark-circle-outline',
    '/supplier/newSupplierChatInbox?conversationId=' || v_conv, null, 'offer-accepted:' || o.id);
  perform public.new_mfg_end_internal(v_prev_int); return jsonb_build_object('ok', true, 'conversationId', v_conv, 'quotationId', v_quo, 'purchaseOrderId', v_po);
end; $$;

-- =====================================================================
-- 9. RLS for chat + quotations, grants, realtime, storage
-- =====================================================================
alter table public.new_business_conversations enable row level security;
alter table public.new_business_messages enable row level security;
alter table public.new_business_chat_quotations enable row level security;

drop policy if exists conv_party_read on public.new_business_conversations;
create policy conv_party_read on public.new_business_conversations for select to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id) or (select public.is_admin()));
drop policy if exists conv_party_insert on public.new_business_conversations;
create policy conv_party_insert on public.new_business_conversations for insert to authenticated
  with check ((select auth.uid()) in (manufacturer_user_id, supplier_user_id));
drop policy if exists conv_party_update on public.new_business_conversations;
create policy conv_party_update on public.new_business_conversations for update to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id))
  with check ((select auth.uid()) in (manufacturer_user_id, supplier_user_id));

drop policy if exists msg_party_read on public.new_business_messages;
create policy msg_party_read on public.new_business_messages for select to authenticated
  using ((select public.new_chat_is_participant(conversation_id)) or (select public.is_admin()));
drop policy if exists msg_party_insert on public.new_business_messages;
create policy msg_party_insert on public.new_business_messages for insert to authenticated
  with check ((select public.new_chat_is_participant(conversation_id)) and sender_id = (select auth.uid()));

drop policy if exists quo_party_read on public.new_business_chat_quotations;
create policy quo_party_read on public.new_business_chat_quotations for select to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id) or (select public.is_admin()));
drop policy if exists quo_party_insert on public.new_business_chat_quotations;
create policy quo_party_insert on public.new_business_chat_quotations for insert to authenticated
  with check ((select public.new_chat_is_participant(conversation_id)));
drop policy if exists quo_party_update on public.new_business_chat_quotations;
create policy quo_party_update on public.new_business_chat_quotations for update to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id))
  with check ((select auth.uid()) in (manufacturer_user_id, supplier_user_id));

grant select, insert on public.new_business_conversations to authenticated;
grant update (conversation_status) on public.new_business_conversations to authenticated;
grant select, insert on public.new_business_messages to authenticated;
grant select, insert, update on public.new_business_chat_quotations to authenticated;
grant all on public.new_business_conversations, public.new_business_messages, public.new_business_chat_quotations to service_role;

-- Function execute grants (authenticated-facing RPCs)
revoke all on function public.new_adjust_ingredient_stock(uuid, numeric, text, boolean, text) from public, anon;
revoke all on function public.new_delete_supplier_ingredient(uuid) from public, anon;
revoke all on function public.new_confirm_requirement_and_reserve_stock(uuid, text, text) from public, anon;
revoke all on function public.new_chat_mark_read(text) from public, anon;
revoke all on function public.new_chat_unread_total() from public, anon;
revoke all on function public.new_supplier_directory(text) from public, anon;
revoke all on function public.new_po_grant_credit(uuid, integer, text) from public, anon;
revoke all on function public.new_po_update_status(uuid, text, text, text) from public, anon;
revoke all on function public.new_accept_open_request_offer(uuid) from public, anon;
grant execute on function public.new_adjust_ingredient_stock(uuid, numeric, text, boolean, text) to authenticated, service_role;
grant execute on function public.new_delete_supplier_ingredient(uuid) to authenticated, service_role;
grant execute on function public.new_confirm_requirement_and_reserve_stock(uuid, text, text) to authenticated, service_role;
grant execute on function public.new_chat_mark_read(text) to authenticated, service_role;
grant execute on function public.new_chat_unread_total() to authenticated, service_role;
grant execute on function public.new_supplier_directory(text) to authenticated, service_role;
grant execute on function public.new_po_grant_credit(uuid, integer, text) to authenticated, service_role;
grant execute on function public.new_po_update_status(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.new_accept_open_request_offer(uuid) to authenticated, service_role;
revoke all on function public.new_mfg_internal() from public, anon;
grant execute on function public.new_mfg_internal() to authenticated, service_role;

-- Realtime
do $$
declare t text;
begin
  foreach t in array array['new_business_conversations','new_business_messages','new_business_chat_quotations',
                           'new_supplier_payment_requests','new_purchase_orders','new_open_request_offers']
  loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Private storage for chat attachments: <conversation_id>/<images|documents>/<file>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('business-chat-attachments', 'business-chat-attachments', false, 26214400,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "new_biz_chat_read" on storage.objects;
create policy "new_biz_chat_read" on storage.objects for select to authenticated
  using (bucket_id = 'business-chat-attachments' and public.new_chat_is_participant((storage.foldername(name))[1]));
drop policy if exists "new_biz_chat_insert" on storage.objects;
create policy "new_biz_chat_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'business-chat-attachments' and public.new_chat_is_participant((storage.foldername(name))[1])
              and (storage.foldername(name))[2] in ('images','documents'));
