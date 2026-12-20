-- PicklePro · Manufacturer module · migration 03: recipes, production, maturation, QC, finished stock, FIFO allocation.
-- Depends on new_mfg_01/02 and the customer module (customer_products, new_product_inventory, order_items,
-- new_batch_allocations). Clients have SELECT only; every write is a SECURITY DEFINER RPC.
-- Sellable stock exists ONLY when a batch passed QC: new_manufacturer_set_stock is disabled.

create sequence if not exists public.new_production_batch_seq start 1001;

-- ---------------------------------------------------------------------
-- 1. Recipes (manufacturer enters, admin approves). Revisions/snapshots are internal only.
-- ---------------------------------------------------------------------
create table if not exists public.new_recipes (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id),
  product_id text not null references public.customer_products(id),
  status text not null default 'DRAFT' check (status in ('DRAFT','SUBMITTED','APPROVED','REJECTED','ARCHIVED')),
  revision integer not null default 1,
  shelf_life_days integer not null check (shelf_life_days between 1 and 1095),
  maturation_days integer not null default 0 check (maturation_days between 0 and 365),
  process_notes text not null default '',
  submitted_at timestamptz,
  reviewed_by uuid,
  reviewed_at timestamptz,
  rejection_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists new_recipe_one_approved on public.new_recipes (manufacturer_user_id, product_id) where status = 'APPROVED';
create unique index if not exists new_recipe_one_open on public.new_recipes (manufacturer_user_id, product_id) where status in ('DRAFT','SUBMITTED');

create table if not exists public.new_recipe_ingredients (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.new_recipes(id) on delete cascade,
  material_key text not null,
  material_name text not null,
  quantity_per_kg numeric(12,4) not null check (quantity_per_kg > 0),
  unit text not null default 'kg',
  unique (recipe_id, material_key)
);

create table if not exists public.new_recipe_snapshots (
  id uuid primary key default gen_random_uuid(),
  recipe_id uuid not null references public.new_recipes(id),
  manufacturer_user_id uuid not null,
  product_id text not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Production batches
-- ---------------------------------------------------------------------
create table if not exists public.new_production_batches (
  id uuid primary key default gen_random_uuid(),
  batch_code text not null unique default ('PB-' || to_char(now(), 'YYMMDD') || '-' || lpad(nextval('public.new_production_batch_seq')::text, 4, '0')),
  manufacturer_user_id uuid not null references auth.users(id),
  product_id text not null references public.customer_products(id),
  product_name text not null default '',
  recipe_id uuid not null references public.new_recipes(id),
  recipe_snapshot_id uuid not null references public.new_recipe_snapshots(id),
  planned_output_kg numeric(12,3) not null check (planned_output_kg > 0),
  produced_kg numeric(12,3),
  wastage_kg numeric(12,3) not null default 0 check (wastage_kg >= 0),
  status text not null default 'IN_PRODUCTION'
    check (status in ('IN_PRODUCTION','MATURING','QC_PENDING','NEEDS_REVIEW','QC_APPROVED','QC_REJECTED')),
  production_date date not null default current_date,
  maturation_days integer not null default 0,
  eligible_date date not null,
  shelf_life_days integer not null,
  storage_location text not null default '',
  notes text not null default '',
  started_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_batches_mfg_idx on public.new_production_batches (manufacturer_user_id, created_at desc);

create table if not exists public.new_batch_lot_consumption (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.new_production_batches(id) on delete cascade,
  lot_id uuid not null references public.new_raw_material_lots(id),
  material_key text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_cost numeric(12,2),
  created_at timestamptz not null default now(),
  unique (batch_id, lot_id)
);

-- ---------------------------------------------------------------------
-- 3. Quality inspections (immutable) and finished-goods stock
-- ---------------------------------------------------------------------
create table if not exists public.new_quality_inspections (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.new_production_batches(id) on delete cascade,
  manufacturer_user_id uuid not null,
  inspector_user_id uuid not null,
  result text not null check (result in ('APPROVED','REJECTED','NEEDS_REVIEW')),
  taste_score integer check (taste_score between 1 and 5),
  aroma_score integer check (aroma_score between 1 and 5),
  texture_score integer check (texture_score between 1 and 5),
  color_score integer check (color_score between 1 and 5),
  ph_value numeric(4,2) check (ph_value between 0 and 14),
  notes text not null default '',
  jar_counts jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.new_finished_batch_stock (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.new_production_batches(id),
  batch_code text not null,
  manufacturer_user_id uuid not null,
  product_id text not null references public.customer_products(id),
  size_label text not null,
  grams integer not null check (grams > 0),
  jars_total integer not null check (jars_total > 0),
  jars_remaining integer not null check (jars_remaining >= 0),
  manufactured_on date not null,
  expiry_date date not null,
  status text not null default 'ELIGIBLE' check (status in ('ELIGIBLE','EXPIRED','RECALLED')),
  status_reason text,
  created_at timestamptz not null default now(),
  constraint new_fbs_remaining_le_total check (jars_remaining <= jars_total),
  unique (batch_id, size_label)
);
create index if not exists new_fbs_fifo_idx on public.new_finished_batch_stock (manufacturer_user_id, product_id, size_label, manufactured_on, created_at)
  where status = 'ELIGIBLE' and jars_remaining > 0;

create or replace function public.new_immutable_row() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'This record is immutable.' using errcode = '42501'; end; $$;
drop trigger if exists new_qc_immutable on public.new_quality_inspections;
create trigger new_qc_immutable before update or delete on public.new_quality_inspections for each row execute function public.new_immutable_row();
drop trigger if exists new_snapshot_immutable on public.new_recipe_snapshots;
create trigger new_snapshot_immutable before update or delete on public.new_recipe_snapshots for each row execute function public.new_immutable_row();

-- extra traceability on customer allocations (additive)
alter table public.new_batch_allocations add column if not exists finished_stock_id uuid;
alter table public.new_batch_allocations add column if not exists order_item_id uuid;
alter table public.new_batch_allocations add column if not exists size_label text;
alter table public.new_batch_allocations add column if not exists jars integer;
alter table public.new_batch_allocations add column if not exists manufactured_on date;
alter table public.new_batch_allocations add column if not exists expiry_date date;
create index if not exists new_alloc_item_idx on public.new_batch_allocations (order_item_id);

-- inventory movement kinds: add EXPIRE / RECALL (superset of the old check)
alter table public.new_inventory_movements drop constraint if exists new_inventory_movements_movement_check;
alter table public.new_inventory_movements add constraint new_inventory_movements_movement_check
  check (movement in ('SET','RESERVE','RELEASE','FINALIZE','RESTOCK','EXPIRE','RECALL'));

-- ---------------------------------------------------------------------
-- 4. RLS (read-only for clients)
-- ---------------------------------------------------------------------
alter table public.new_recipes enable row level security;
alter table public.new_recipe_ingredients enable row level security;
alter table public.new_recipe_snapshots enable row level security;
alter table public.new_production_batches enable row level security;
alter table public.new_batch_lot_consumption enable row level security;
alter table public.new_quality_inspections enable row level security;
alter table public.new_finished_batch_stock enable row level security;

drop policy if exists recipes_read on public.new_recipes;
create policy recipes_read on public.new_recipes for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists recipe_ing_read on public.new_recipe_ingredients;
create policy recipe_ing_read on public.new_recipe_ingredients for select to authenticated
  using (exists (select 1 from public.new_recipes r where r.id = recipe_id and (r.manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))));
drop policy if exists recipe_snap_read on public.new_recipe_snapshots;
create policy recipe_snap_read on public.new_recipe_snapshots for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists batches_read on public.new_production_batches;
create policy batches_read on public.new_production_batches for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists batch_cons_read on public.new_batch_lot_consumption;
create policy batch_cons_read on public.new_batch_lot_consumption for select to authenticated
  using (exists (select 1 from public.new_production_batches b where b.id = batch_id and (b.manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))));
drop policy if exists qc_read on public.new_quality_inspections;
create policy qc_read on public.new_quality_inspections for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists fbs_read on public.new_finished_batch_stock;
create policy fbs_read on public.new_finished_batch_stock for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));

grant select on public.new_recipes, public.new_recipe_ingredients, public.new_recipe_snapshots, public.new_production_batches,
  public.new_batch_lot_consumption, public.new_quality_inspections, public.new_finished_batch_stock to authenticated;
grant all on public.new_recipes, public.new_recipe_ingredients, public.new_recipe_snapshots, public.new_production_batches,
  public.new_batch_lot_consumption, public.new_quality_inspections, public.new_finished_batch_stock to service_role;

-- ---------------------------------------------------------------------
-- 5. Recipe RPCs
-- ---------------------------------------------------------------------
create or replace function public.new_recipe_save(
  p_product_id text, p_shelf_life_days integer, p_maturation_days integer, p_process_notes text, p_ingredients jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; v_id uuid; v_rev integer; i jsonb; v_name text; v_qty numeric; n integer := 0;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can manage recipes.' using errcode = '42501'; end if;
  if not exists (select 1 from public.new_product_manufacturer_map m where m.product_id = p_product_id and m.manufacturer_id = v_uid) then
    raise exception 'This product is not assigned to your manufacturing unit.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_ingredients) <> 'array' or jsonb_array_length(p_ingredients) = 0 then
    raise exception 'A recipe needs at least one ingredient.' using errcode = '22023';
  end if;
  if exists (select 1 from public.new_recipes where manufacturer_user_id = v_uid and product_id = p_product_id and status = 'SUBMITTED') then
    raise exception 'This recipe is under review. You can edit it after the review.' using errcode = 'P0001';
  end if;
  select id into v_id from public.new_recipes where manufacturer_user_id = v_uid and product_id = p_product_id and status = 'DRAFT' for update;
  if v_id is null then
    select coalesce(max(revision), 0) + 1 into v_rev from public.new_recipes where manufacturer_user_id = v_uid and product_id = p_product_id;
    insert into public.new_recipes (manufacturer_user_id, product_id, revision, shelf_life_days, maturation_days, process_notes)
    values (v_uid, p_product_id, v_rev, p_shelf_life_days, coalesce(p_maturation_days, 0), left(coalesce(p_process_notes, ''), 2000))
    returning id into v_id;
  else
    update public.new_recipes set shelf_life_days = p_shelf_life_days, maturation_days = coalesce(p_maturation_days, 0),
      process_notes = left(coalesce(p_process_notes, ''), 2000), updated_at = now() where id = v_id;
    delete from public.new_recipe_ingredients where recipe_id = v_id;
  end if;
  for i in select * from jsonb_array_elements(p_ingredients) loop
    v_name := btrim(coalesce(i ->> 'materialName', ''));
    v_qty := (i ->> 'quantityPerKg')::numeric;
    if v_name = '' or v_qty is null or v_qty <= 0 then raise exception 'Every ingredient needs a name and a positive quantity per kg.' using errcode = '22023'; end if;
    insert into public.new_recipe_ingredients (recipe_id, material_key, material_name, quantity_per_kg, unit)
    values (v_id, lower(v_name), v_name, v_qty, coalesce(nullif(i ->> 'unit', ''), 'kg'));
    n := n + 1;
  end loop;
  return v_id;
end; $$;

create or replace function public.new_recipe_submit(p_recipe_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.new_recipes%rowtype;
begin
  select * into r from public.new_recipes where id = p_recipe_id for update;
  if not found or r.manufacturer_user_id <> auth.uid() then raise exception 'Recipe not found.' using errcode = 'P0002'; end if;
  if r.status <> 'DRAFT' then raise exception 'Only a draft can be submitted.' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.new_recipe_ingredients where recipe_id = r.id) then raise exception 'A recipe needs at least one ingredient.' using errcode = '22023'; end if;
  update public.new_recipes set status = 'SUBMITTED', submitted_at = now(), updated_at = now() where id = r.id;
end; $$;

create or replace function public.new_recipe_review(p_recipe_id uuid, p_approve boolean, p_reason text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r public.new_recipes%rowtype; v_snap uuid; v_pname text;
begin
  if v_uid is null or not public.is_admin() then raise exception 'Only an administrator can review recipes.' using errcode = '42501'; end if;
  select * into r from public.new_recipes where id = p_recipe_id for update;
  if not found then raise exception 'Recipe not found.' using errcode = 'P0002'; end if;
  if r.manufacturer_user_id = v_uid then raise exception 'You cannot review your own recipe.' using errcode = '42501'; end if;
  if r.status <> 'SUBMITTED' then raise exception 'Only a submitted recipe can be reviewed.' using errcode = 'P0001'; end if;
  select name into v_pname from public.customer_products where id = r.product_id;
  if p_approve then
    update public.new_recipes set status = 'ARCHIVED', updated_at = now()
     where manufacturer_user_id = r.manufacturer_user_id and product_id = r.product_id and status = 'APPROVED';
    update public.new_recipes set status = 'APPROVED', reviewed_by = v_uid, reviewed_at = now(), rejection_reason = null, updated_at = now() where id = r.id;
    insert into public.new_recipe_snapshots (recipe_id, manufacturer_user_id, product_id, snapshot)
    values (r.id, r.manufacturer_user_id, r.product_id, jsonb_build_object(
      'recipeId', r.id, 'revision', r.revision, 'productId', r.product_id, 'shelfLifeDays', r.shelf_life_days,
      'maturationDays', r.maturation_days, 'processNotes', r.process_notes, 'approvedAt', now(),
      'ingredients', (select coalesce(jsonb_agg(jsonb_build_object('materialKey', i.material_key, 'materialName', i.material_name,
         'quantityPerKg', i.quantity_per_kg, 'unit', i.unit) order by i.material_key), '[]'::jsonb)
         from public.new_recipe_ingredients i where i.recipe_id = r.id)))
    returning id into v_snap;
  else
    if length(coalesce(p_reason, '')) < 3 then raise exception 'A rejection reason is required.' using errcode = '22023'; end if;
    update public.new_recipes set status = 'REJECTED', reviewed_by = v_uid, reviewed_at = now(), rejection_reason = left(p_reason, 500), updated_at = now() where id = r.id;
  end if;
  perform public.new_notify(r.manufacturer_user_id, 'manufacturer', 'RECIPE',
    'Recipe ' || case when p_approve then 'approved' else 'rejected' end || ': ' || coalesce(v_pname, r.product_id),
    case when p_approve then 'You can now start production.' else left(p_reason, 200) end,
    'book-outline', '/manufacturer/newRecipeManagement', null, 'recipe:' || r.id || ':' || case when p_approve then 'A' else 'R' end);
  return coalesce(v_snap, r.id);
end; $$;

-- Coverage of every product (so the UI can show which of the 56 still lack an approved recipe)
create or replace view public.new_recipe_coverage with (security_invoker = true) as
select p.id as product_id, p.name as product_name, m.manufacturer_id,
       (select r.status from public.new_recipes r where r.product_id = p.id and r.manufacturer_user_id = m.manufacturer_id
         order by case r.status when 'APPROVED' then 1 when 'SUBMITTED' then 2 when 'DRAFT' then 3 when 'REJECTED' then 4 else 5 end limit 1) as recipe_status
from public.customer_products p
left join public.new_product_manufacturer_map m on m.product_id = p.id
where p.is_active;
grant select on public.new_recipe_coverage to authenticated;

-- ---------------------------------------------------------------------
-- 6. Production verification + start (reserve -> consume FIFO lots in ONE transaction)
-- ---------------------------------------------------------------------
create or replace function public.new_production_check(p_product_id text, p_planned_kg numeric)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); r public.new_recipes%rowtype; ing record; v_avail numeric; v_lines jsonb := '[]'::jsonb; v_ok boolean := true; v_errors jsonb := '[]'::jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if p_planned_kg is null or p_planned_kg <= 0 then raise exception 'Planned output must be positive.' using errcode = '22023'; end if;
  select * into r from public.new_recipes where manufacturer_user_id = v_uid and product_id = p_product_id and status = 'APPROVED';
  if not found then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array('No approved recipe for this product. Submit the recipe for admin approval first.'), 'requirements', '[]'::jsonb);
  end if;
  for ing in select * from public.new_recipe_ingredients where recipe_id = r.id order by material_key loop
    select coalesce(sum(l.on_hand_quantity - l.reserved_quantity), 0) into v_avail
      from public.new_raw_material_lots l
     where l.manufacturer_user_id = v_uid and l.material_key = ing.material_key and l.status = 'ACTIVE'
       and (l.expiry_date is null or l.expiry_date >= current_date);
    v_lines := v_lines || jsonb_build_object('materialKey', ing.material_key, 'materialName', ing.material_name, 'unit', ing.unit,
      'required', round(ing.quantity_per_kg * p_planned_kg, 3), 'available', v_avail,
      'shortfall', greatest(round(ing.quantity_per_kg * p_planned_kg, 3) - v_avail, 0));
    if v_avail < round(ing.quantity_per_kg * p_planned_kg, 3) then
      v_ok := false;
      v_errors := v_errors || to_jsonb('Insufficient ' || ing.material_name || ': need ' || round(ing.quantity_per_kg * p_planned_kg, 3) || ', usable ' || v_avail || '.');
    end if;
  end loop;
  return jsonb_build_object('ok', v_ok, 'errors', v_errors, 'requirements', v_lines, 'recipeId', r.id,
    'maturationDays', r.maturation_days, 'shelfLifeDays', r.shelf_life_days);
end; $$;

create or replace function public.new_start_production(
  p_product_id text, p_planned_kg numeric, p_storage_location text default '', p_notes text default '', p_production_date date default current_date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_info record; r public.new_recipes%rowtype; v_snap uuid; v_b public.new_production_batches%rowtype;
  ing record; lot record; v_need numeric; v_take numeric; v_pname text; v_chk jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can produce.' using errcode = '42501'; end if;
  if p_production_date > current_date then raise exception 'Production date cannot be in the future.' using errcode = '22023'; end if;
  if not exists (select 1 from public.new_product_manufacturer_map m where m.product_id = p_product_id and m.manufacturer_id = v_uid) then
    raise exception 'This product is not assigned to your manufacturing unit.' using errcode = '42501';
  end if;
  v_chk := public.new_production_check(p_product_id, p_planned_kg);
  if not (v_chk ->> 'ok')::boolean then raise exception '%', (v_chk -> 'errors') ->> 0 using errcode = 'P0001'; end if;
  select * into r from public.new_recipes where id = (v_chk ->> 'recipeId')::uuid;
  select id into v_snap from public.new_recipe_snapshots where recipe_id = r.id order by created_at desc limit 1;
  select name into v_pname from public.customer_products where id = p_product_id;
  insert into public.new_production_batches (manufacturer_user_id, product_id, product_name, recipe_id, recipe_snapshot_id, planned_output_kg,
    production_date, maturation_days, eligible_date, shelf_life_days, storage_location, notes, started_by)
  values (v_uid, p_product_id, coalesce(v_pname, p_product_id), r.id, v_snap, p_planned_kg, p_production_date, r.maturation_days,
    p_production_date + r.maturation_days, r.shelf_life_days, left(coalesce(p_storage_location, ''), 120), left(coalesce(p_notes, ''), 500), v_uid)
  returning * into v_b;
  for ing in select * from public.new_recipe_ingredients where recipe_id = r.id order by material_key loop
    v_need := round(ing.quantity_per_kg * p_planned_kg, 3);
    -- FIFO by receipt; food safety first: skip expired / quarantined lots, earliest-expiring usable lot first among equals
    for lot in select * from public.new_raw_material_lots
                where manufacturer_user_id = v_uid and material_key = ing.material_key and status = 'ACTIVE'
                  and on_hand_quantity - reserved_quantity > 0 and (expiry_date is null or expiry_date >= current_date)
                order by received_at, expiry_date nulls last, id for update loop
      exit when v_need <= 0;
      v_take := least(v_need, lot.on_hand_quantity - lot.reserved_quantity);
      perform public.new_raw_ledger_post(lot.id, 'RESERVED', v_take, 'batch', v_b.id::text, 'Reserved for ' || v_b.batch_code, v_uid);
      perform public.new_raw_ledger_post(lot.id, 'CONSUMED', v_take, 'batch', v_b.id::text, 'Consumed by ' || v_b.batch_code, v_uid, true);
      insert into public.new_batch_lot_consumption (batch_id, lot_id, material_key, quantity, unit_cost) values (v_b.id, lot.id, ing.material_key, v_take, lot.unit_cost);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then raise exception 'Insufficient % to start production.', ing.material_name using errcode = 'P0001'; end if;
  end loop;
  return jsonb_build_object('batchId', v_b.id, 'batchCode', v_b.batch_code, 'status', v_b.status, 'eligibleDate', v_b.eligible_date);
end; $$;

create or replace function public.new_complete_production(p_batch_id uuid, p_produced_kg numeric, p_wastage_kg numeric default 0)
returns public.new_production_batches language plpgsql security definer set search_path = '' as $$
declare b public.new_production_batches%rowtype;
begin
  select * into b from public.new_production_batches where id = p_batch_id for update;
  if not found or b.manufacturer_user_id <> auth.uid() then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if b.status <> 'IN_PRODUCTION' then raise exception 'Batch is already %.', b.status using errcode = 'P0001'; end if;
  if p_produced_kg is null or p_produced_kg <= 0 then raise exception 'Enter the actual produced quantity.' using errcode = '22023'; end if;
  if coalesce(p_wastage_kg, 0) < 0 then raise exception 'Wastage cannot be negative.' using errcode = '22023'; end if;
  if p_produced_kg > b.planned_output_kg * 1.25 then raise exception 'Produced quantity is more than 125%% of the plan — check the entry.' using errcode = '22023'; end if;
  update public.new_production_batches
     set produced_kg = p_produced_kg, wastage_kg = coalesce(p_wastage_kg, 0), updated_at = now(),
         status = case when maturation_days > 0 then 'MATURING' else 'QC_PENDING' end
   where id = b.id returning * into b;
  return b;
end; $$;

-- Maturation must finish before QC (FIFO never overrides food safety)
create or replace function public.new_batch_ready_for_qc(p_batch_id uuid)
returns public.new_production_batches language plpgsql security definer set search_path = '' as $$
declare b public.new_production_batches%rowtype;
begin
  select * into b from public.new_production_batches where id = p_batch_id for update;
  if not found or b.manufacturer_user_id <> auth.uid() then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if b.status <> 'MATURING' then raise exception 'Batch is %, not maturing.', b.status using errcode = 'P0001'; end if;
  if current_date < b.eligible_date then raise exception 'Maturation is not complete until %.', b.eligible_date using errcode = 'P0001'; end if;
  update public.new_production_batches set status = 'QC_PENDING', updated_at = now() where id = b.id returning * into b;
  return b;
end; $$;

-- ---------------------------------------------------------------------
-- 7. Inventory sync helper + QC inspection (APPROVED creates sellable stock)
-- ---------------------------------------------------------------------
create or replace function public.new_fs_adjust_inventory(p_mfr uuid, p_product text, p_size text, p_delta integer, p_movement text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.new_product_inventory (product_id, size_label, manufacturer_id, available_jars, updated_at)
  values (p_product, p_size, p_mfr, greatest(p_delta, 0), now())
  on conflict (product_id, size_label, manufacturer_id)
  do update set available_jars = public.new_product_inventory.available_jars + p_delta, updated_at = now();
  insert into public.new_inventory_movements (product_id, size_label, manufacturer_id, movement, quantity, actor_user_id)
  values (p_product, p_size, p_mfr, p_movement, abs(p_delta), auth.uid());
end; $$;

create or replace function public.new_qc_inspect(
  p_batch_id uuid, p_result text, p_taste integer, p_aroma integer, p_texture integer, p_color integer,
  p_ph numeric, p_notes text, p_jar_counts jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); b public.new_production_batches%rowtype; v_new text; v_kg numeric := 0; v_sizes jsonb; k text; v_jars integer; v_grams integer;
  v_qc uuid; v_count integer := 0;
begin
  select * into b from public.new_production_batches where id = p_batch_id for update;
  if not found or b.manufacturer_user_id <> v_uid then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if b.status not in ('QC_PENDING','NEEDS_REVIEW') then raise exception 'Batch is %; QC applies only to matured batches awaiting inspection.', b.status using errcode = 'P0001'; end if;
  if current_date < b.eligible_date then raise exception 'Maturation is not complete until %.', b.eligible_date using errcode = 'P0001'; end if;
  if p_result not in ('APPROVED','REJECTED','NEEDS_REVIEW') then raise exception 'Result must be APPROVED, REJECTED or NEEDS_REVIEW.' using errcode = '22023'; end if;
  if p_result <> 'APPROVED' and length(coalesce(p_notes, '')) < 3 then raise exception 'Notes are required unless the batch is approved.' using errcode = '22023'; end if;
  if p_result = 'APPROVED' then
    if p_taste is null or p_aroma is null or p_texture is null or p_color is null or p_ph is null then
      raise exception 'Taste, aroma, texture, colour and pH are required to approve.' using errcode = '22023';
    end if;
    if least(p_taste, p_aroma, p_texture, p_color) < 3 then raise exception 'A score below 3 cannot be approved — mark NEEDS_REVIEW or REJECTED.' using errcode = '22023'; end if;
    if jsonb_typeof(p_jar_counts) <> 'object' or p_jar_counts = '{}'::jsonb then raise exception 'Enter the jar counts per size.' using errcode = '22023'; end if;
    select sizes into v_sizes from public.customer_products where id = b.product_id;
    if not exists (select 1 from public.new_product_manufacturer_map m where m.product_id = b.product_id and m.manufacturer_id = v_uid) then
      raise exception 'This product is not assigned to your manufacturing unit.' using errcode = '42501';
    end if;
    for k in select jsonb_object_keys(p_jar_counts) loop
      v_jars := (p_jar_counts ->> k)::integer;
      select (s ->> 'grams')::integer into v_grams from jsonb_array_elements(coalesce(v_sizes, '[]'::jsonb)) s where s ->> 'label' = k;
      if v_grams is null then raise exception 'Unknown size % for this product.', k using errcode = '22023'; end if;
      if v_jars is null or v_jars < 0 then raise exception 'Jar counts cannot be negative.' using errcode = '22023'; end if;
      v_kg := v_kg + v_jars * v_grams / 1000.0;
    end loop;
    if v_kg <= 0 then raise exception 'Enter at least one jar.' using errcode = '22023'; end if;
    if v_kg > b.produced_kg then raise exception 'Jars filled (% kg) exceed the produced quantity (% kg).', round(v_kg, 3), b.produced_kg using errcode = '23514'; end if;
  end if;
  v_new := case p_result when 'APPROVED' then 'QC_APPROVED' when 'REJECTED' then 'QC_REJECTED' else 'NEEDS_REVIEW' end;
  insert into public.new_quality_inspections (batch_id, manufacturer_user_id, inspector_user_id, result, taste_score, aroma_score, texture_score,
    color_score, ph_value, notes, jar_counts)
  values (b.id, v_uid, v_uid, p_result, p_taste, p_aroma, p_texture, p_color, p_ph, left(coalesce(p_notes, ''), 1000), p_jar_counts) returning id into v_qc;
  update public.new_production_batches set status = v_new, updated_at = now() where id = b.id;
  if p_result = 'APPROVED' then
    for k in select jsonb_object_keys(p_jar_counts) loop
      v_jars := (p_jar_counts ->> k)::integer;
      continue when v_jars = 0;
      select (s ->> 'grams')::integer into v_grams from jsonb_array_elements(v_sizes) s where s ->> 'label' = k;
      insert into public.new_finished_batch_stock (batch_id, batch_code, manufacturer_user_id, product_id, size_label, grams, jars_total, jars_remaining,
        manufactured_on, expiry_date)
      values (b.id, b.batch_code, v_uid, b.product_id, k, v_grams, v_jars, v_jars, b.production_date, b.production_date + b.shelf_life_days);
      perform public.new_fs_adjust_inventory(v_uid, b.product_id, k, v_jars, 'RESTOCK');
      v_count := v_count + 1;
    end loop;
  end if;
  return jsonb_build_object('inspectionId', v_qc, 'batchStatus', v_new, 'stockLines', v_count);
end; $$;

-- ---------------------------------------------------------------------
-- 8. Expiry and recall (customer-visible stock leaves the aggregate immediately)
-- ---------------------------------------------------------------------
create or replace function public.new_expire_finished_stock()
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select * from public.new_finished_batch_stock where status = 'ELIGIBLE' and expiry_date < current_date order by id for update loop
    update public.new_finished_batch_stock set status = 'EXPIRED', status_reason = 'Passed expiry date' where id = r.id;
    if r.jars_remaining > 0 then
      update public.new_product_inventory set available_jars = greatest(available_jars - r.jars_remaining, 0), updated_at = now()
       where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_user_id;
      insert into public.new_inventory_movements (product_id, size_label, manufacturer_id, movement, quantity) values (r.product_id, r.size_label, r.manufacturer_user_id, 'EXPIRE', r.jars_remaining);
    end if;
    n := n + 1;
  end loop;
  return n;
end; $$;

create or replace function public.new_recall_batch(p_batch_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); b public.new_production_batches%rowtype; r record; v_orders integer;
begin
  select * into b from public.new_production_batches where id = p_batch_id for update;
  if not found or (b.manufacturer_user_id <> v_uid and not public.is_admin()) then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if length(coalesce(p_reason, '')) < 3 then raise exception 'A recall reason is required.' using errcode = '22023'; end if;
  for r in select * from public.new_finished_batch_stock where batch_id = b.id and status = 'ELIGIBLE' for update loop
    update public.new_finished_batch_stock set status = 'RECALLED', status_reason = left(p_reason, 300) where id = r.id;
    if r.jars_remaining > 0 then
      update public.new_product_inventory set available_jars = greatest(available_jars - r.jars_remaining, 0), updated_at = now()
       where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_user_id;
      insert into public.new_inventory_movements (product_id, size_label, manufacturer_id, movement, quantity, actor_user_id) values (r.product_id, r.size_label, r.manufacturer_user_id, 'RECALL', r.jars_remaining, v_uid);
    end if;
  end loop;
  select count(distinct order_id) into v_orders from public.new_batch_allocations where production_batch_id = b.id::text and allocation_status in ('ALLOCATED','DISPATCHED');
  return jsonb_build_object('batchId', b.id, 'affectedOrders', v_orders);
end; $$;

-- ---------------------------------------------------------------------
-- 9. Customer order <-> batch FIFO allocation (eligible, approved, non-expired batches only)
-- ---------------------------------------------------------------------
create or replace function public.new_alloc_on_item_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare fs record; v_need integer := new.quantity; v_take integer; v_onum text; v_codes text[] := '{}'; v_first text;
begin
  if new.stock_state <> 'RESERVED' or new.manufacturer_id is null then return null; end if;
  select order_number into v_onum from public.customer_orders where id = new.order_id;
  for fs in select * from public.new_finished_batch_stock
             where manufacturer_user_id = new.manufacturer_id and product_id = new.product_id and size_label = new.size_label
               and status = 'ELIGIBLE' and jars_remaining > 0 and expiry_date > current_date
             order by manufactured_on, created_at, id for update loop
    exit when v_need <= 0;
    v_take := least(v_need, fs.jars_remaining);
    update public.new_finished_batch_stock set jars_remaining = jars_remaining - v_take where id = fs.id;
    insert into public.new_batch_allocations (order_id, order_number, fulfillment_id, manufacturer_id, batch_code, production_batch_id, product_id, product_name,
      allocated_quantity_kg, finished_stock_id, order_item_id, size_label, jars, manufactured_on, expiry_date, preservation_start_date)
    values (new.order_id, coalesce(v_onum, new.order_id), new.fulfillment_id, new.manufacturer_id, fs.batch_code, fs.batch_id::text, new.product_id, new.product_name,
      v_take * fs.grams / 1000.0, fs.id, new.id, new.size_label, v_take, fs.manufactured_on, fs.expiry_date, fs.manufactured_on::text);
    v_codes := v_codes || fs.batch_code;
    v_need := v_need - v_take;
  end loop;
  if v_need > 0 then raise exception 'No QC-approved, unexpired batch stock left for % (%).', new.product_name, new.size_label using errcode = 'P0001'; end if;
  v_first := v_codes[1];
  update public.order_items set batch_number = array_to_string(v_codes, ', '),
         batch_id = (select production_batch_id from public.new_batch_allocations where order_item_id = new.id order by allocated_at limit 1)
   where id = new.id;
  return null;
end; $$;
drop trigger if exists new_alloc_on_item_insert on public.order_items;
create trigger new_alloc_on_item_insert after insert on public.order_items
  for each row execute function public.new_alloc_on_item_insert();

create or replace function public.new_alloc_on_item_state() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  if old.stock_state = 'RESERVED' and new.stock_state = 'RELEASED' then
    for a in select * from public.new_batch_allocations where order_item_id = new.id and allocation_status = 'ALLOCATED' for update loop
      update public.new_finished_batch_stock set jars_remaining = least(jars_remaining + a.jars, jars_total) where id = a.finished_stock_id;
      update public.new_batch_allocations set allocation_status = 'RESTORED', restored_at = now() where id = a.id;
    end loop;
  elsif old.stock_state = 'RESERVED' and new.stock_state = 'FINALIZED' then
    update public.new_batch_allocations set allocation_status = 'DISPATCHED', dispatched_at = now() where order_item_id = new.id and allocation_status = 'ALLOCATED';
  end if;
  return null;
end; $$;
drop trigger if exists new_alloc_on_item_state on public.order_items;
create trigger new_alloc_on_item_state after update of stock_state on public.order_items
  for each row execute function public.new_alloc_on_item_state();

-- Manual "set jars" would bypass QC: disable it. Stock now comes only from QC-approved batches.
create or replace function public.new_manufacturer_set_stock(p_product_id text, p_size_label text, p_available_jars integer)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Stock is added only from QC-approved production batches. Complete production and quality control to restock.' using errcode = 'P0001';
end; $$;

-- ---------------------------------------------------------------------
-- 10. Grants
-- ---------------------------------------------------------------------
revoke all on function public.new_recipe_save(text, integer, integer, text, jsonb) from public, anon;
revoke all on function public.new_recipe_submit(uuid) from public, anon;
revoke all on function public.new_recipe_review(uuid, boolean, text) from public, anon;
revoke all on function public.new_production_check(text, numeric) from public, anon;
revoke all on function public.new_start_production(text, numeric, text, text, date) from public, anon;
revoke all on function public.new_complete_production(uuid, numeric, numeric) from public, anon;
revoke all on function public.new_batch_ready_for_qc(uuid) from public, anon;
revoke all on function public.new_qc_inspect(uuid, text, integer, integer, integer, integer, numeric, text, jsonb) from public, anon;
revoke all on function public.new_recall_batch(uuid, text) from public, anon;
revoke all on function public.new_fs_adjust_inventory(uuid, text, text, integer, text) from public, anon, authenticated;
revoke all on function public.new_expire_finished_stock() from public, anon, authenticated;
revoke all on function public.new_alloc_on_item_insert() from public, anon, authenticated;
revoke all on function public.new_alloc_on_item_state() from public, anon, authenticated;
grant execute on function public.new_recipe_save(text, integer, integer, text, jsonb) to authenticated;
grant execute on function public.new_recipe_submit(uuid) to authenticated;
grant execute on function public.new_recipe_review(uuid, boolean, text) to authenticated;
grant execute on function public.new_production_check(text, numeric) to authenticated;
grant execute on function public.new_start_production(text, numeric, text, text, date) to authenticated;
grant execute on function public.new_complete_production(uuid, numeric, numeric) to authenticated;
grant execute on function public.new_batch_ready_for_qc(uuid) to authenticated;
grant execute on function public.new_qc_inspect(uuid, text, integer, integer, integer, integer, numeric, text, jsonb) to authenticated;
grant execute on function public.new_recall_batch(uuid, text) to authenticated;
grant execute on function public.new_fs_adjust_inventory(uuid, text, text, integer, text) to service_role;
grant execute on function public.new_expire_finished_stock() to service_role;
