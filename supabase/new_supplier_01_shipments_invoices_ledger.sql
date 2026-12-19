-- PicklePro Supplier Module, migration 1 (NON-PAYMENT).
-- STATUS: PROPOSED. Tested only in the local shadow database. NOT applied to live Supabase (needs explicit approval).
-- Contents: godown profile columns + delete protection, admin-managed ingredient categories, stock transfers + godown stock
-- ledger view, supplier order confirmation, shipments with seven sequential delivery stages (plus PREPARING), shipment
-- history, proof storage, supplier invoices + receivables (read-only link to verified payment history; NO payment processing),
-- audit helper. Additive only: no existing table, policy or function is dropped or altered destructively.
-- Payments / Razorpay objects are referenced read-only (new_supplier_payment_history) and never modified.
-- ROLLBACK: drop the new_* objects created here (shipments, history, invoices, receipts, transfers, categories, views, functions);
-- the added godown/purchase-order columns are nullable and can stay.

-- ---------------------------------------------------------------------
-- 0. Helper: supplier audit log writer (existing table supplier_audit_logs)
-- ---------------------------------------------------------------------
create or replace function public.new_supplier_audit(p_supplier uuid, p_action text, p_from text, p_to text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_supplier is null or not exists (select 1 from public.supplier_profiles where id = p_supplier) then return; end if;
  insert into public.supplier_audit_logs (supplier_id, actor_user_id, actor_role, actor_name, action, from_status, to_status, note)
  values (p_supplier, auth.uid(), 'supplier',
          coalesce((select s.org_name from public.supplier_profiles s where s.id = p_supplier), ''),
          left(p_action, 80), left(p_from, 80), left(p_to, 80), left(coalesce(p_note, ''), 500));
end; $$;
revoke all on function public.new_supplier_audit(uuid, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 1. Godown profile columns + delete protection
-- ---------------------------------------------------------------------
alter table public.new_supplier_godowns
  add column if not exists contact_person text not null default '',
  add column if not exists contact_number text not null default '',
  add column if not exists storage_capacity_kg numeric(14,3) check (storage_capacity_kg is null or storage_capacity_kg > 0),
  add column if not exists godown_type text not null default '',
  add column if not exists registration_details text not null default '',
  add column if not exists photo_paths jsonb not null default '[]'::jsonb;

create or replace function public.new_godown_delete_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.new_supplier_ingredients i
              where i.godown_id = old.id and (i.total_quantity_kg > 0 or i.reserved_quantity_kg > 0)) then
    raise exception 'This godown still holds stock. Transfer the stock to another godown first.' using errcode = '23503';
  end if;
  return old;
end; $$;
drop trigger if exists new_godown_delete_guard on public.new_supplier_godowns;
create trigger new_godown_delete_guard before delete on public.new_supplier_godowns
  for each row execute function public.new_godown_delete_guard();

-- ---------------------------------------------------------------------
-- 2. Admin-managed ingredient categories
-- ---------------------------------------------------------------------
create table if not exists public.new_ingredient_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(btrim(name)) between 2 and 80),
  sort_order integer not null default 100,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into public.new_ingredient_categories (name, sort_order) values
  ('Fruits', 10), ('Vegetables', 20), ('Meat and Poultry', 30), ('Oils and Mediums', 40),
  ('Spices', 50), ('Chillies', 60), ('Salt and Preservatives', 70), ('Pulses & Seeds', 80),
  ('Other Raw Materials', 90),
  -- legacy names already used by the existing Supplier Hub and tests; kept active for compatibility (admin can deactivate later)
  ('Fruits & Vegetables', 210), ('Meat & Poultry', 220), ('Spices & Chillies', 230), ('Oils & Mediums', 240),
  ('Salt, Jaggery & Herbs', 250)
on conflict (name) do nothing;

alter table public.new_ingredient_categories enable row level security;
drop policy if exists cat_read on public.new_ingredient_categories;
create policy cat_read on public.new_ingredient_categories for select to authenticated using (true);
drop policy if exists cat_admin_write on public.new_ingredient_categories;
create policy cat_admin_write on public.new_ingredient_categories for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

create or replace function public.new_ingredient_category_check()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.ingredient_category is distinct from old.ingredient_category then
    if not exists (select 1 from public.new_ingredient_categories c where c.name = new.ingredient_category and c.is_active) then
      raise exception 'Unknown or inactive ingredient category: %', new.ingredient_category;
    end if;
  end if;
  return new;
end; $$;
drop trigger if exists new_ingredient_category_check on public.new_supplier_ingredients;
create trigger new_ingredient_category_check before insert or update of ingredient_category on public.new_supplier_ingredients
  for each row execute function public.new_ingredient_category_check();
alter table public.new_supplier_ingredients alter column ingredient_category set default 'Other Raw Materials';

-- ---------------------------------------------------------------------
-- 3. Stock transfers between godowns + godown-level ledger / inventory views
-- ---------------------------------------------------------------------
create table if not exists public.new_stock_transfers (
  id uuid primary key default gen_random_uuid(),
  supplier_user_id uuid not null references auth.users(id) on delete cascade,
  from_ingredient_id uuid references public.new_supplier_ingredients(id) on delete set null,
  to_ingredient_id uuid references public.new_supplier_ingredients(id) on delete set null,
  from_godown_id uuid references public.new_supplier_godowns(id) on delete set null,
  to_godown_id uuid references public.new_supplier_godowns(id) on delete set null,
  ingredient_name text not null,
  quantity_kg numeric(14,3) not null check (quantity_kg > 0),
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists new_stock_transfers_supplier_idx on public.new_stock_transfers (supplier_user_id, created_at desc);

create or replace function public.new_transfer_stock(p_ingredient_id uuid, p_to_godown_id uuid, p_quantity_kg numeric, p_note text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_prev text; v_uid uuid := auth.uid(); s public.new_supplier_ingredients%rowtype; d public.new_supplier_ingredients%rowtype;
  g public.new_supplier_godowns%rowtype; v_tid uuid;
begin
  if not public.is_approved_supplier() then raise exception 'Only approved suppliers can transfer stock.' using errcode = '42501'; end if;
  if p_quantity_kg is null or p_quantity_kg <= 0 then raise exception 'Transfer quantity must be greater than zero.'; end if;
  select * into s from public.new_supplier_ingredients where id = p_ingredient_id for update;
  if not found or s.supplier_user_id <> v_uid then raise exception 'Listing not found.' using errcode = '42501'; end if;
  select * into g from public.new_supplier_godowns where id = p_to_godown_id;
  if not found or g.supplier_user_id <> v_uid or not g.is_active then raise exception 'Destination godown is not available.' using errcode = '42501'; end if;
  if s.godown_id is not distinct from g.id then raise exception 'Source and destination godown are the same.'; end if;
  if p_quantity_kg > s.available_quantity_kg then
    raise exception 'Only % kg is available to transfer (reserved stock cannot move).', s.available_quantity_kg;
  end if;

  v_prev := public.new_mfg_begin_internal();
  select * into d from public.new_supplier_ingredients
   where supplier_user_id = v_uid and godown_id = g.id and ingredient_name = s.ingredient_name
     and quality_grade = s.quality_grade and ingredient_category = s.ingredient_category
   order by created_at limit 1 for update;
  if not found then
    insert into public.new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category,
      total_quantity_kg, available_quantity_kg, quality_grade, custom_quality_specs, price_per_kg, description, image_urls)
    values (v_uid, g.id, s.ingredient_name, s.ingredient_category, 0, 0, s.quality_grade, s.custom_quality_specs,
      s.price_per_kg, s.description, s.image_urls)
    returning * into d;
  end if;

  perform set_config('app.new_stock_change_type', 'TRANSFER_OUT', true);
  perform set_config('app.new_stock_note', left('Transfer to ' || g.godown_name || '. ' || coalesce(p_note, ''), 300), true);
  update public.new_supplier_ingredients
     set available_quantity_kg = available_quantity_kg - p_quantity_kg, total_quantity_kg = total_quantity_kg - p_quantity_kg
   where id = s.id;
  perform set_config('app.new_stock_change_type', 'TRANSFER_IN', true);
  perform set_config('app.new_stock_note', left('Transfer from ' || coalesce(s.godown_name, 'previous godown') || '. ' || coalesce(p_note, ''), 300), true);
  update public.new_supplier_ingredients
     set available_quantity_kg = available_quantity_kg + p_quantity_kg, total_quantity_kg = total_quantity_kg + p_quantity_kg
   where id = d.id;
  perform set_config('app.new_stock_change_type', '', true);
  perform set_config('app.new_stock_note', '', true);

  insert into public.new_stock_transfers (supplier_user_id, from_ingredient_id, to_ingredient_id, from_godown_id, to_godown_id,
    ingredient_name, quantity_kg, note)
  values (v_uid, s.id, d.id, s.godown_id, g.id, s.ingredient_name, p_quantity_kg, left(coalesce(p_note, ''), 300))
  returning id into v_tid;
  perform public.new_supplier_audit(v_uid, 'STOCK_TRANSFER', s.godown_name, g.godown_name,
    s.ingredient_name || ' ' || p_quantity_kg || ' kg');
  perform public.new_mfg_end_internal(v_prev);
  return v_tid;
end; $$;

create or replace view public.new_godown_stock_ledger with (security_invoker = true) as
  select l.id, l.created_at, l.supplier_user_id, i.godown_id, i.ingredient_name, l.ingredient_id, l.change_type, l.delta_kg,
         l.previous_available_kg, l.new_available_kg, l.previous_reserved_kg, l.new_reserved_kg, l.note
    from public.new_ingredient_stock_logs l join public.new_supplier_ingredients i on i.id = l.ingredient_id;

create or replace view public.new_godown_inventory with (security_invoker = true) as
  select g.id as godown_id, g.supplier_user_id, g.godown_name, g.storage_capacity_kg,
         coalesce(sum(i.total_quantity_kg), 0) as stored_kg,
         coalesce(sum(i.available_quantity_kg), 0) as available_kg,
         coalesce(sum(i.reserved_quantity_kg), 0) as reserved_kg,
         count(i.id) as listing_count,
         case when g.storage_capacity_kg is null then null
              else greatest(g.storage_capacity_kg - coalesce(sum(i.total_quantity_kg), 0), 0) end as free_capacity_kg
    from public.new_supplier_godowns g left join public.new_supplier_ingredients i on i.godown_id = g.id
   group by g.id;

alter table public.new_stock_transfers enable row level security;
drop policy if exists transfers_owner_read on public.new_stock_transfers;
create policy transfers_owner_read on public.new_stock_transfers for select to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()));

-- ---------------------------------------------------------------------
-- 4. Purchase-order supplier confirmation
-- ---------------------------------------------------------------------
alter table public.new_purchase_orders add column if not exists supplier_confirmed_at timestamptz;

create or replace function public.new_supplier_confirm_po(p_purchase_order_id uuid)
returns public.new_purchase_orders language plpgsql security definer set search_path = '' as $$
declare p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); v_prev text;
begin
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  if p.status <> 'CONFIRMED' then
    raise exception 'Only a confirmed (paid or credit-term) purchase order can be accepted for fulfilment; current status is %.', p.status;
  end if;
  if p.supplier_confirmed_at is not null then return p; end if;
  v_prev := public.new_mfg_begin_internal();
  update public.new_purchase_orders set supplier_confirmed_at = now() where id = p.id returning * into p;
  perform public.new_notify(p.manufacturer_user_id, 'manufacturer', 'PURCHASE_ORDER',
    'PO ' || p.po_number || ' accepted by supplier', p.material_name || ' will be prepared for dispatch.',
    'checkmark-circle-outline', '/manufacturer/newPurchaseOrders', null, 'po-ack:' || p.id);
  perform public.new_supplier_audit(v_uid, 'PO_CONFIRMED', null, p.po_number, p.material_name);
  perform public.new_mfg_end_internal(v_prev);
  return p;
end; $$;

-- ---------------------------------------------------------------------
-- 5. Shipments: PREPARING + seven sequential delivery stages
-- ---------------------------------------------------------------------
create sequence if not exists public.new_shipment_seq;

create table if not exists public.new_shipments (
  id uuid primary key default gen_random_uuid(),
  shipment_ref text not null unique default ('PP-SH-' || nextval('public.new_shipment_seq')::text),
  purchase_order_id uuid not null references public.new_purchase_orders(id) on delete restrict,
  supplier_user_id uuid not null references auth.users(id),
  manufacturer_user_id uuid not null references auth.users(id),
  godown_id uuid references public.new_supplier_godowns(id) on delete set null,
  ingredient_id uuid references public.new_supplier_ingredients(id) on delete set null,
  material_name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit text not null default 'kg',
  stage text not null default 'PREPARING' check (stage in ('PREPARING','ORDER_PREPARED','PACKAGING_COMPLETED',
    'READY_FOR_DISPATCH','DISPATCHED','IN_TRANSIT','REACHED_DESTINATION','DELIVERED','CANCELLED')),
  prepared_quantity numeric(14,3) check (prepared_quantity is null or prepared_quantity >= 0),
  packaging_details text not null default '',
  transporter_name text not null default '',
  vehicle_number text not null default '',
  tracking_reference text not null default '',
  dispatch_date date,
  expected_arrival date,
  delivery_remarks text not null default '',
  preparation_photo_paths jsonb not null default '[]'::jsonb,
  proof_of_dispatch_path text,
  proof_of_delivery_path text,
  dispatched_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_shipments_po_idx on public.new_shipments (purchase_order_id);
create index if not exists new_shipments_supplier_idx on public.new_shipments (supplier_user_id, created_at desc);
create index if not exists new_shipments_mfg_idx on public.new_shipments (manufacturer_user_id, created_at desc);
create index if not exists new_shipments_godown_idx on public.new_shipments (godown_id);
create index if not exists new_shipments_ingredient_idx on public.new_shipments (ingredient_id);

create table if not exists public.new_shipment_stage_history (
  id bigserial primary key,
  shipment_id uuid not null references public.new_shipments(id) on delete cascade,
  from_stage text,
  to_stage text not null,
  actor_user_id uuid,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists new_shipment_hist_idx on public.new_shipment_stage_history (shipment_id, created_at);

drop trigger if exists new_shipments_touch on public.new_shipments;
create trigger new_shipments_touch before update on public.new_shipments
  for each row execute function public.new_mfg_touch_updated_at();

create or replace function public.new_ship_stage_order(p_stage text) returns integer
language sql immutable set search_path = '' as $$
  select case p_stage when 'PREPARING' then 0 when 'ORDER_PREPARED' then 1 when 'PACKAGING_COMPLETED' then 2
    when 'READY_FOR_DISPATCH' then 3 when 'DISPATCHED' then 4 when 'IN_TRANSIT' then 5
    when 'REACHED_DESTINATION' then 6 when 'DELIVERED' then 7 else null end;
$$;

-- Start preparing: creates a shipment (partial shipments allowed; total never exceeds PO quantity)
create or replace function public.new_ship_create(p_purchase_order_id uuid, p_quantity numeric,
  p_godown_id uuid default null, p_ingredient_id uuid default null)
returns public.new_shipments language plpgsql security definer set search_path = '' as $$
declare p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); v_planned numeric; sh public.new_shipments%rowtype;
        v_prev text; v_gd uuid := p_godown_id;
begin
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  if p.status not in ('CONFIRMED','DISPATCHED','PARTIALLY_RECEIVED') or p.supplier_confirmed_at is null then
    raise exception 'The purchase order must be confirmed and accepted by the supplier before preparation starts.';
  end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Shipment quantity must be greater than zero.'; end if;
  select coalesce(sum(quantity), 0) into v_planned from public.new_shipments
   where purchase_order_id = p.id and stage <> 'CANCELLED';
  if v_planned + p_quantity > p.quantity then
    raise exception 'Shipment quantity exceeds the remaining order quantity (% of % already planned).', v_planned, p.quantity;
  end if;
  if p_ingredient_id is not null then
    select godown_id into v_gd from public.new_supplier_ingredients
     where id = p_ingredient_id and supplier_user_id = v_uid;
    if not found then raise exception 'Listing not found.' using errcode = '42501'; end if;
    v_gd := coalesce(p_godown_id, v_gd);
  end if;
  if v_gd is not null and not exists (select 1 from public.new_supplier_godowns g where g.id = v_gd and g.supplier_user_id = v_uid) then
    raise exception 'Godown does not belong to this supplier.' using errcode = '42501';
  end if;
  v_prev := public.new_mfg_begin_internal();
  insert into public.new_shipments (purchase_order_id, supplier_user_id, manufacturer_user_id, godown_id, ingredient_id,
    material_name, quantity, unit)
  values (p.id, v_uid, p.manufacturer_user_id, v_gd, p_ingredient_id, p.material_name, p_quantity, p.unit)
  returning * into sh;
  insert into public.new_shipment_stage_history (shipment_id, from_stage, to_stage, actor_user_id, note)
  values (sh.id, null, 'PREPARING', v_uid, 'Preparation started');
  perform public.new_notify(p.manufacturer_user_id, 'manufacturer', 'SHIPMENT',
    'Preparing ' || p.po_number, p.material_name || ' · ' || p_quantity || ' ' || p.unit || ' is being prepared.',
    'cube-outline', '/manufacturer/newPurchaseOrders', null, 'ship:' || sh.id || ':PREPARING');
  perform public.new_supplier_audit(v_uid, 'SHIPMENT_CREATED', null, sh.shipment_ref, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return sh;
end; $$;

-- Advance one stage at a time. Details (all optional unless stated): transporter_name, vehicle_number, tracking_reference,
-- dispatch_date, expected_arrival, remarks, packaging_details, prepared_quantity, photo_paths, proof_path
create or replace function public.new_ship_advance(p_shipment_id uuid, p_to_stage text, p_details jsonb default '{}'::jsonb)
returns public.new_shipments language plpgsql security definer set search_path = '' as $$
declare
  sh public.new_shipments%rowtype; p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); v_prev text;
  v_from int; v_to int; d jsonb := coalesce(p_details, '{}'::jsonb);
  v_tr text; v_veh text; v_trk text; v_proof text;
begin
  select * into sh from public.new_shipments where id = p_shipment_id for update;
  if not found or sh.supplier_user_id <> v_uid then raise exception 'Shipment not found.' using errcode = '42501'; end if;
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  if sh.stage in ('DELIVERED','CANCELLED') then raise exception 'Shipment is already %.', lower(sh.stage); end if;

  v_prev := public.new_mfg_begin_internal();
  select * into p from public.new_purchase_orders where id = sh.purchase_order_id for update;

  if p_to_stage = 'CANCELLED' then
    if public.new_ship_stage_order(sh.stage) >= 4 then raise exception 'A dispatched shipment cannot be cancelled.'; end if;
    update public.new_shipments set stage = 'CANCELLED', delivery_remarks = left(coalesce(d->>'remarks', ''), 300)
     where id = sh.id returning * into sh;
    insert into public.new_shipment_stage_history (shipment_id, from_stage, to_stage, actor_user_id, note)
    values (sh.id, 'PREPARING', 'CANCELLED', v_uid, left(coalesce(d->>'remarks', ''), 300));
    perform public.new_supplier_audit(v_uid, 'SHIPMENT_CANCELLED', null, sh.shipment_ref, coalesce(d->>'remarks', ''));
    perform public.new_mfg_end_internal(v_prev);
    return sh;
  end if;

  v_from := public.new_ship_stage_order(sh.stage);
  v_to := public.new_ship_stage_order(p_to_stage);
  if v_to is null then raise exception 'Unknown delivery stage: %', p_to_stage; end if;
  if v_to <> v_from + 1 then
    raise exception 'Invalid transition: % to %. Stages must follow the sequence.', sh.stage, p_to_stage;
  end if;

  v_tr := nullif(btrim(coalesce(d->>'transporter_name', sh.transporter_name)), '');
  v_veh := nullif(btrim(coalesce(d->>'vehicle_number', sh.vehicle_number)), '');
  v_trk := nullif(btrim(coalesce(d->>'tracking_reference', sh.tracking_reference)), '');
  v_proof := nullif(btrim(coalesce(d->>'proof_path', '')), '');

  if p_to_stage = 'DISPATCHED' then
    if v_tr is null then raise exception 'Transporter name is required to dispatch.'; end if;
    if v_trk is null and v_veh is null then raise exception 'A tracking reference or vehicle number is required to dispatch.'; end if;
    if p.status not in ('CONFIRMED','PARTIALLY_RECEIVED','DISPATCHED') then
      raise exception 'The purchase order is % and cannot be dispatched.', p.status;
    end if;
    if p.status in ('CONFIRMED','PARTIALLY_RECEIVED') then
      -- reuse the existing PO state machine (also writes PO history and notifies both parties)
      perform public.new_po_update_status(p.id, 'DISPATCHED', 'Shipment ' || sh.shipment_ref, coalesce(v_trk, v_veh));
    end if;
  end if;
  if p_to_stage = 'DELIVERED' and v_proof is null and sh.proof_of_delivery_path is null then
    raise exception 'Proof of delivery is required to mark a shipment delivered.';
  end if;

  update public.new_shipments set
    stage = p_to_stage,
    transporter_name = coalesce(v_tr, ''), vehicle_number = coalesce(v_veh, ''), tracking_reference = coalesce(v_trk, ''),
    dispatch_date = case when p_to_stage = 'DISPATCHED' then coalesce(nullif(d->>'dispatch_date', '')::date, current_date) else dispatch_date end,
    expected_arrival = coalesce(nullif(d->>'expected_arrival', '')::date, expected_arrival),
    packaging_details = left(coalesce(d->>'packaging_details', packaging_details), 500),
    prepared_quantity = coalesce(nullif(d->>'prepared_quantity', '')::numeric, prepared_quantity),
    preparation_photo_paths = case when d ? 'photo_paths' then d->'photo_paths' else preparation_photo_paths end,
    proof_of_dispatch_path = case when p_to_stage = 'DISPATCHED' and v_proof is not null then v_proof else proof_of_dispatch_path end,
    proof_of_delivery_path = case when p_to_stage = 'DELIVERED' and v_proof is not null then v_proof else proof_of_delivery_path end,
    delivery_remarks = left(coalesce(d->>'remarks', delivery_remarks), 300),
    dispatched_at = case when p_to_stage = 'DISPATCHED' then now() else dispatched_at end,
    delivered_at = case when p_to_stage = 'DELIVERED' then now() else delivered_at end
  where id = sh.id returning * into sh;

  if sh.prepared_quantity is not null and sh.prepared_quantity > sh.quantity then
    raise exception 'Prepared quantity cannot exceed the shipment quantity.';
  end if;

  insert into public.new_shipment_stage_history (shipment_id, from_stage, to_stage, actor_user_id, note)
  values (sh.id, case v_from when 0 then 'PREPARING' else (select s from unnest(array['PREPARING','ORDER_PREPARED','PACKAGING_COMPLETED','READY_FOR_DISPATCH','DISPATCHED','IN_TRANSIT','REACHED_DESTINATION','DELIVERED']) with ordinality t(s, o) where o = v_from + 1) end,
          p_to_stage, v_uid, left(coalesce(d->>'remarks', ''), 300));
  perform public.new_notify(sh.manufacturer_user_id, 'manufacturer', 'SHIPMENT',
    'Shipment ' || sh.shipment_ref || ': ' || replace(initcap(lower(p_to_stage)), '_', ' '),
    sh.material_name || ' · ' || sh.quantity || ' ' || sh.unit
      || case when p_to_stage = 'DELIVERED' then ' — please inspect and record the received quantity.' else '' end,
    'car-outline', '/manufacturer/newMaterialReceiving', null, 'ship:' || sh.id || ':' || p_to_stage);
  perform public.new_supplier_audit(v_uid, 'SHIPMENT_' || p_to_stage, null, sh.shipment_ref, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return sh;
end; $$;

alter table public.new_shipments enable row level security;
alter table public.new_shipment_stage_history enable row level security;
drop policy if exists ship_party_read on public.new_shipments;
create policy ship_party_read on public.new_shipments for select to authenticated
  using (supplier_user_id = (select auth.uid()) or manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists ship_hist_party_read on public.new_shipment_stage_history;
create policy ship_hist_party_read on public.new_shipment_stage_history for select to authenticated
  using (exists (select 1 from public.new_shipments s where s.id = shipment_id and
    (s.supplier_user_id = (select auth.uid()) or s.manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))));

-- Proof / photo storage: private bucket, path = <supplier_uid>/<shipment_id>/<file>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('new-shipment-proofs', 'new-shipment-proofs', false, 10485760,
        array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;
drop policy if exists new_ship_proof_insert on storage.objects;
create policy new_ship_proof_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'new-shipment-proofs' and (storage.foldername(name))[1] = (select auth.uid())::text
              and (select public.is_approved_supplier()));
drop policy if exists new_ship_proof_read on storage.objects;
create policy new_ship_proof_read on storage.objects for select to authenticated
  using (bucket_id = 'new-shipment-proofs' and (
    (storage.foldername(name))[1] = (select auth.uid())::text
    or exists (select 1 from public.new_shipments s where s.id::text = (storage.foldername(name))[2]
               and s.manufacturer_user_id = (select auth.uid()))
    or (select public.is_admin())));

-- ---------------------------------------------------------------------
-- 6. Supplier invoices + receivables (NO payment processing)
-- ---------------------------------------------------------------------
create sequence if not exists public.new_supplier_invoice_seq;

create table if not exists public.new_supplier_invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique default ('PP-INV-' || nextval('public.new_supplier_invoice_seq')::text),
  purchase_order_id uuid not null unique references public.new_purchase_orders(id) on delete restrict,
  supplier_user_id uuid not null references auth.users(id),
  manufacturer_user_id uuid not null references auth.users(id),
  material_name text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit text not null default 'kg',
  price_per_unit numeric(12,2) not null check (price_per_unit > 0),
  subtotal numeric(14,2) not null check (subtotal > 0),
  tax_rate numeric(5,2) not null default 0 check (tax_rate between 0 and 100),
  tax_amount numeric(14,2) not null default 0 check (tax_amount >= 0),
  total_amount numeric(14,2) not null check (total_amount > 0),
  invoice_date date not null default current_date,
  due_date date not null,
  notes text not null default '',
  status text not null default 'ISSUED' check (status in ('ISSUED','CANCELLED')),
  created_at timestamptz not null default now(),
  check (due_date >= invoice_date)
);
create index if not exists new_supplier_invoices_supplier_idx on public.new_supplier_invoices (supplier_user_id, invoice_date desc);
create index if not exists new_supplier_invoices_mfg_idx on public.new_supplier_invoices (manufacturer_user_id);

-- Receipts the supplier records for offline settlement (cash/bank) against credit-term invoices. Verified online payments are
-- read from new_supplier_payment_history and are never written here.
create table if not exists public.new_supplier_invoice_receipts (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.new_supplier_invoices(id) on delete restrict,
  supplier_user_id uuid not null references auth.users(id),
  amount_inr numeric(14,2) not null check (amount_inr > 0),
  mode text not null check (mode in ('BANK_TRANSFER','CASH','CHEQUE','UPI','OTHER')),
  reference text not null default '',
  received_on date not null default current_date,
  note text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists new_invoice_receipt_ref_uq on public.new_supplier_invoice_receipts (invoice_id, reference) where reference <> '';
create index if not exists new_invoice_receipts_invoice_idx on public.new_supplier_invoice_receipts (invoice_id);
create index if not exists new_invoice_receipts_supplier_idx on public.new_supplier_invoice_receipts (supplier_user_id);

create or replace function public.new_supplier_generate_invoice(p_purchase_order_id uuid, p_tax_rate numeric, p_due_date date default null, p_notes text default '')
returns public.new_supplier_invoices language plpgsql security definer set search_path = '' as $$
declare p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); inv public.new_supplier_invoices%rowtype;
        v_tax numeric(14,2); v_sub numeric(14,2); v_due date; v_prev text;
begin
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  select * into inv from public.new_supplier_invoices where purchase_order_id = p.id;
  if found then return inv; end if;  -- idempotent: one invoice per purchase order
  if p.status in ('AWAITING_PAYMENT','CANCELLED') then
    raise exception 'An invoice can only be generated for a confirmed purchase order (status is %).', p.status;
  end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 then raise exception 'Enter the applicable tax rate (0 if none).'; end if;
  v_sub := p.total_amount;
  v_tax := round(v_sub * p_tax_rate / 100, 2);
  v_due := coalesce(p_due_date, current_date + coalesce(p.credit_days, 0));
  v_prev := public.new_mfg_begin_internal();
  insert into public.new_supplier_invoices (purchase_order_id, supplier_user_id, manufacturer_user_id, material_name, quantity,
    unit, price_per_unit, subtotal, tax_rate, tax_amount, total_amount, due_date, notes)
  values (p.id, v_uid, p.manufacturer_user_id, p.material_name, p.quantity, p.unit, p.price_per_unit, v_sub, p_tax_rate, v_tax,
    v_sub + v_tax, v_due, left(coalesce(p_notes, ''), 500))
  returning * into inv;
  perform public.new_notify(p.manufacturer_user_id, 'manufacturer', 'INVOICE', 'Invoice ' || inv.invoice_number,
    p.material_name || ' · Rs. ' || inv.total_amount || ' · due ' || inv.due_date, 'receipt-outline',
    '/manufacturer/newPurchaseOrders', null, 'inv:' || inv.id);
  perform public.new_supplier_audit(v_uid, 'INVOICE_GENERATED', null, inv.invoice_number, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return inv;
end; $$;

create or replace function public.new_supplier_record_receipt(p_invoice_id uuid, p_amount numeric, p_mode text,
  p_reference text default '', p_received_on date default null, p_note text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare inv public.new_supplier_invoices%rowtype; v_uid uuid := auth.uid(); v_recv numeric; v_id uuid; v_prev text;
begin
  select * into inv from public.new_supplier_invoices where id = p_invoice_id for update;
  if not found or inv.supplier_user_id <> v_uid then raise exception 'Invoice not found.' using errcode = '42501'; end if;
  if inv.status <> 'ISSUED' then raise exception 'Invoice is %.', lower(inv.status); end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Receipt amount must be greater than zero.'; end if;
  select coalesce((select sum(h.amount_inr) from public.new_supplier_payment_history h
                    where h.purchase_order_id = inv.purchase_order_id and h.payment_status = 'PAID' and h.failure_reason is null), 0)
       + coalesce((select sum(r.amount_inr) from public.new_supplier_invoice_receipts r where r.invoice_id = inv.id), 0)
    into v_recv;
  if v_recv + p_amount > inv.total_amount then
    raise exception 'Receipt exceeds the outstanding amount (Rs. % outstanding).', inv.total_amount - v_recv;
  end if;
  v_prev := public.new_mfg_begin_internal();
  insert into public.new_supplier_invoice_receipts (invoice_id, supplier_user_id, amount_inr, mode, reference, received_on, note)
  values (inv.id, v_uid, p_amount, p_mode, left(coalesce(p_reference, ''), 120), coalesce(p_received_on, current_date), left(coalesce(p_note, ''), 300))
  returning id into v_id;
  perform public.new_supplier_audit(v_uid, 'RECEIPT_RECORDED', null, inv.invoice_number, 'Rs. ' || p_amount || ' via ' || p_mode);
  perform public.new_mfg_end_internal(v_prev);
  return v_id;
end; $$;

create or replace view public.new_supplier_receivables with (security_invoker = true) as
  select i.id as invoice_id, i.invoice_number, i.purchase_order_id, i.supplier_user_id, i.manufacturer_user_id, i.material_name,
         i.quantity, i.unit, i.subtotal, i.tax_rate, i.tax_amount, i.total_amount, i.invoice_date, i.due_date, i.status,
         x.verified_paid, x.recorded_receipts,
         (x.verified_paid + x.recorded_receipts) as amount_received,
         greatest(i.total_amount - x.verified_paid - x.recorded_receipts, 0) as outstanding_amount,
         case when i.status = 'CANCELLED' then 'CANCELLED'
              when x.verified_paid + x.recorded_receipts >= i.total_amount then 'PAID'
              when i.due_date < current_date then 'OVERDUE'
              when x.verified_paid + x.recorded_receipts > 0 then 'PARTIALLY_PAID'
              else 'UNPAID' end as payment_state
    from public.new_supplier_invoices i
    cross join lateral (
      select coalesce((select sum(h.amount_inr) from public.new_supplier_payment_history h
                        where h.purchase_order_id = i.purchase_order_id and h.payment_status = 'PAID' and h.failure_reason is null), 0) as verified_paid,
             coalesce((select sum(r.amount_inr) from public.new_supplier_invoice_receipts r where r.invoice_id = i.id), 0) as recorded_receipts
    ) x;

alter table public.new_supplier_invoices enable row level security;
alter table public.new_supplier_invoice_receipts enable row level security;
drop policy if exists inv_party_read on public.new_supplier_invoices;
create policy inv_party_read on public.new_supplier_invoices for select to authenticated
  using (supplier_user_id = (select auth.uid()) or manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists inv_receipt_read on public.new_supplier_invoice_receipts;
create policy inv_receipt_read on public.new_supplier_invoice_receipts for select to authenticated
  using (supplier_user_id = (select auth.uid()) or (select public.is_admin()));

-- ---------------------------------------------------------------------
-- 7. Grants: reads only for clients; all writes go through the RPCs above
-- ---------------------------------------------------------------------
revoke all on public.new_ingredient_categories, public.new_stock_transfers, public.new_shipments, public.new_shipment_stage_history,
  public.new_supplier_invoices, public.new_supplier_invoice_receipts,
  public.new_godown_stock_ledger, public.new_godown_inventory, public.new_supplier_receivables from anon, authenticated;
grant select on public.new_ingredient_categories, public.new_stock_transfers, public.new_shipments, public.new_shipment_stage_history,
  public.new_supplier_invoices, public.new_supplier_invoice_receipts,
  public.new_godown_stock_ledger, public.new_godown_inventory, public.new_supplier_receivables to authenticated;
grant insert, update, delete on public.new_ingredient_categories to authenticated;  -- admin-only via RLS policy cat_admin_write
grant all on public.new_ingredient_categories, public.new_stock_transfers, public.new_shipments, public.new_shipment_stage_history,
  public.new_supplier_invoices, public.new_supplier_invoice_receipts to service_role;
grant usage, select on sequence public.new_shipment_seq, public.new_supplier_invoice_seq,
  public.new_shipment_stage_history_id_seq to service_role;

revoke execute on function public.new_transfer_stock(uuid, uuid, numeric, text), public.new_supplier_confirm_po(uuid),
  public.new_ship_create(uuid, numeric, uuid, uuid), public.new_ship_advance(uuid, text, jsonb),
  public.new_supplier_generate_invoice(uuid, numeric, date, text),
  public.new_supplier_record_receipt(uuid, numeric, text, text, date, text) from public, anon;
grant execute on function public.new_transfer_stock(uuid, uuid, numeric, text), public.new_supplier_confirm_po(uuid),
  public.new_ship_create(uuid, numeric, uuid, uuid), public.new_ship_advance(uuid, text, jsonb),
  public.new_supplier_generate_invoice(uuid, numeric, date, text),
  public.new_supplier_record_receipt(uuid, numeric, text, text, date, text) to authenticated;
revoke execute on function public.new_godown_delete_guard(), public.new_ingredient_category_check() from public, anon, authenticated;
revoke execute on function public.new_ship_stage_order(text) from public, anon;
grant execute on function public.new_ship_stage_order(text) to authenticated;

-- Stage 5 hardening applied to the new relations (matches live baseline: no TRUNCATE/REFERENCES/TRIGGER/MAINTAIN for clients)
revoke truncate, references, trigger on public.new_ingredient_categories, public.new_stock_transfers, public.new_shipments,
  public.new_shipment_stage_history, public.new_supplier_invoices, public.new_supplier_invoice_receipts,
  public.new_godown_stock_ledger, public.new_godown_inventory, public.new_supplier_receivables from anon, authenticated;
do $$ declare r record; begin
  for r in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','v')
             and c.relname in ('new_ingredient_categories','new_stock_transfers','new_shipments','new_shipment_stage_history',
               'new_supplier_invoices','new_supplier_invoice_receipts','new_godown_stock_ledger','new_godown_inventory','new_supplier_receivables') loop
    if current_setting('server_version_num')::int >= 170000 then
      execute format('revoke maintain on table public.%I from anon, authenticated', r.relname);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 8. Godown update RPC (the Supplier Hub service already calls this name; it did not exist in any migration, so editing a
--    godown failed). Also stores the new godown profile fields and re-syncs the denormalised address on its listings.
-- ---------------------------------------------------------------------
create or replace function public.new_update_godown_and_sync_ingredients(
  p_godown_id uuid, p_godown_name text, p_address text, p_city text, p_state text, p_postal_code text,
  p_contact_person text default null, p_contact_number text default null, p_storage_capacity_kg numeric default null,
  p_godown_type text default null, p_registration_details text default null, p_photo_paths jsonb default null)
returns public.new_supplier_godowns language plpgsql security definer set search_path = '' as $$
declare g public.new_supplier_godowns%rowtype; v_uid uuid := auth.uid(); v_prev text; v_held numeric;
begin
  if not public.is_approved_supplier() then raise exception 'Only approved suppliers can edit godowns.' using errcode = '42501'; end if;
  select * into g from public.new_supplier_godowns where id = p_godown_id for update;
  if not found or g.supplier_user_id <> v_uid then raise exception 'Godown not found.' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_godown_name, ''))) < 2 then raise exception 'Godown name is required.'; end if;
  if p_storage_capacity_kg is not null then
    select coalesce(sum(total_quantity_kg), 0) into v_held from public.new_supplier_ingredients where godown_id = g.id;
    if p_storage_capacity_kg <= 0 then raise exception 'Storage capacity must be greater than zero.'; end if;
    if p_storage_capacity_kg < v_held then
      raise exception 'Capacity % kg is below the % kg currently stored.', p_storage_capacity_kg, v_held;
    end if;
  end if;
  v_prev := public.new_mfg_begin_internal();
  update public.new_supplier_godowns set
    godown_name = btrim(p_godown_name), address = coalesce(p_address, address), city = coalesce(p_city, city),
    state = coalesce(p_state, state), postal_code = coalesce(p_postal_code, postal_code),
    contact_person = coalesce(left(p_contact_person, 120), contact_person),
    contact_number = coalesce(left(p_contact_number, 30), contact_number),
    storage_capacity_kg = coalesce(p_storage_capacity_kg, storage_capacity_kg),
    godown_type = coalesce(left(p_godown_type, 80), godown_type),
    registration_details = coalesce(left(p_registration_details, 300), registration_details),
    photo_paths = coalesce(p_photo_paths, photo_paths)
  where id = g.id returning * into g;
  update public.new_supplier_ingredients set godown_id = g.id where godown_id = g.id;  -- guard trigger re-syncs name/address
  perform public.new_supplier_audit(v_uid, 'GODOWN_UPDATED', null, g.godown_name, g.city);
  perform public.new_mfg_end_internal(v_prev);
  return g;
end; $$;
revoke execute on function public.new_update_godown_and_sync_ingredients(uuid, text, text, text, text, text, text, text, numeric, text, text, jsonb) from public, anon;
grant execute on function public.new_update_godown_and_sync_ingredients(uuid, text, text, text, text, text, text, text, numeric, text, text, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- 9. Supplier type: add "Registered Supplier Business" (spec: Individual Farmer, FPO, Cooperative, Registered Supplier Business).
--    Widening only: existing rows stay valid. Non-farmer types already require PAN, bank proof and business registration.
-- ---------------------------------------------------------------------
alter table public.supplier_profiles drop constraint if exists supplier_profiles_supplier_type_check;
alter table public.supplier_profiles add constraint supplier_profiles_supplier_type_check
  check (supplier_type in ('Farmer Producer Organization', 'Agricultural Cooperative', 'Individual Farmer', 'Registered Supplier Business'));

-- ---------------------------------------------------------------------
-- 10. Supplier privacy: a supplier may read ONLY its own listings. The previous policy let every approved supplier read all
--     other suppliers' active listings (prices, quantities, godown addresses). Manufacturers keep marketplace read access.
--     Narrowing change to an existing policy - needs explicit approval when applied to live.
-- ---------------------------------------------------------------------
drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and (select public.is_approved_manufacturer()));
