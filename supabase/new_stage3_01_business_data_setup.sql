-- PicklePro · Stage 3 · business-data setup: readiness overview, packaging/labour cost inputs, opening stock.
-- STATUS: APPLIED to live Supabase (user-approved "Apply Stage 3 migration") via apply_migration; live checks passed.
-- Depends on: new_mfg_01..03, new_recipe_master / workflow, new_mapping_01, new_stage1_01.
-- Principles
--  * No value is defaulted or estimated. A cost that has not been entered is NULL / absent; an unapproved value stays PENDING_VALIDATION.
--  * Existing hard gates are NOT changed: production needs an APPROVED recipe (which needs validated shelf life + maturation) and stock;
--    MRP only plans APPROVED recipes; finished stock needs completed maturation (stage 1) + QC. This migration only reports readiness.
--  * Writes happen only through the RPCs below; the new tables are read-only for clients; history is append-only.

-- ---------------------------------------------------------------------
-- 1. Packaging / labour / other cost inputs (per product, versioned, approval required)
-- ---------------------------------------------------------------------
create table if not exists public.new_product_cost_inputs (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.customer_products(id) on delete restrict,
  cost_kind text not null check (cost_kind in ('PACKAGING','LABOUR','OTHER')),
  size_label text not null default '',
  basis text not null check (basis in ('PER_JAR','PER_KG','PER_BATCH')),
  version integer not null default 1 check (version >= 1),
  amount_inr numeric not null check (amount_inr > 0 and amount_inr < 10000000),
  evidence_reference text not null check (length(btrim(evidence_reference)) >= 10),
  status text not null default 'PENDING_VALIDATION' check (status in ('PENDING_VALIDATION','APPROVED','REJECTED')),
  entered_by uuid not null,
  entered_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  unique (product_id, cost_kind, size_label, basis, version),
  check ((status = 'PENDING_VALIDATION' and reviewed_by is null) or (status <> 'PENDING_VALIDATION' and reviewed_by is not null and reviewed_at is not null)),
  check (status <> 'REJECTED' or length(btrim(coalesce(review_note, ''))) >= 3)
);
create index if not exists new_pci_product_idx on public.new_product_cost_inputs (product_id, cost_kind, status);

create table if not exists public.new_product_cost_input_history (
  id uuid primary key default gen_random_uuid(),
  cost_input_id uuid not null,
  product_id text not null,
  event text not null,
  actor_user_id uuid not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists new_pci_hist_idx on public.new_product_cost_input_history (cost_input_id, created_at);

-- an entered value is never edited in place: the amount/evidence are frozen, only the review fields may change once
create or replace function public.new_pci_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Cost inputs cannot be deleted.' using errcode = '42501'; end if;
  if old.status <> 'PENDING_VALIDATION' then raise exception 'A reviewed cost input cannot be changed; enter a new version.' using errcode = '42501'; end if;
  if new.product_id <> old.product_id or new.cost_kind <> old.cost_kind or new.size_label <> old.size_label or new.basis <> old.basis
     or new.version <> old.version or new.amount_inr <> old.amount_inr or new.evidence_reference <> old.evidence_reference or new.entered_by <> old.entered_by then
    raise exception 'Entered values are fixed; enter a new version instead.' using errcode = '42501';
  end if;
  return new;
end; $$;
revoke all on function public.new_pci_guard() from public, anon, authenticated;
drop trigger if exists new_pci_guard_trg on public.new_product_cost_inputs;
create trigger new_pci_guard_trg before update or delete on public.new_product_cost_inputs for each row execute function public.new_pci_guard();
drop trigger if exists new_pci_hist_append_only on public.new_product_cost_input_history;
create trigger new_pci_hist_append_only before update or delete on public.new_product_cost_input_history for each row execute function public.new_append_only_guard();

-- who may enter: Super Admin / admin, or the approved manufacturer the product is assigned to
create or replace function public.new_pci_can_enter(p_product_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    public.is_admin()
    or exists (select 1 from public.new_product_manufacturer_map m
                 join public.manufacturer_profiles mp on mp.id = m.manufacturer_id and mp.status = 'APPROVED'
                where m.product_id = p_product_id and m.manufacturer_id = auth.uid()));
$$;
revoke all on function public.new_pci_can_enter(text) from public, anon;
grant execute on function public.new_pci_can_enter(text) to authenticated;

create or replace function public.new_cost_input_save(
  p_product_id text, p_cost_kind text, p_size_label text, p_basis text, p_amount_inr numeric, p_evidence_reference text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_ver integer; v_id uuid; v_size text := btrim(coalesce(p_size_label, ''));
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if not exists (select 1 from public.customer_products where id = p_product_id) then raise exception 'Product not found.' using errcode = 'P0002'; end if;
  if not public.new_pci_can_enter(p_product_id) then raise exception 'You are not allowed to enter costs for this product.' using errcode = '42501'; end if;
  if p_amount_inr is null or p_amount_inr <= 0 then raise exception 'Enter the actual amount in rupees (greater than zero). Leave the cost unentered if it is not known.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_evidence_reference, ''))) < 10 then raise exception 'Evidence (invoice, quotation, payroll record reference) is required (at least 10 characters).' using errcode = '22023'; end if;
  perform pg_advisory_xact_lock(hashtext(p_product_id || '|' || p_cost_kind || '|' || v_size || '|' || coalesce(p_basis, '')));
  select coalesce(max(version), 0) + 1 into v_ver from public.new_product_cost_inputs
   where product_id = p_product_id and cost_kind = p_cost_kind and size_label = v_size and basis = p_basis;
  insert into public.new_product_cost_inputs (product_id, cost_kind, size_label, basis, version, amount_inr, evidence_reference, entered_by)
  values (p_product_id, p_cost_kind, v_size, p_basis, v_ver, p_amount_inr, btrim(p_evidence_reference), v_uid) returning id into v_id;
  insert into public.new_product_cost_input_history (cost_input_id, product_id, event, actor_user_id, detail)
  values (v_id, p_product_id, 'ENTERED', v_uid, jsonb_build_object('kind', p_cost_kind, 'basis', p_basis, 'version', v_ver, 'amount', p_amount_inr));
  return v_id;
end; $$;

create or replace function public.new_cost_input_review(p_id uuid, p_approve boolean, p_note text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); c public.new_product_cost_inputs%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if not public.is_super_admin() then raise exception 'Only a Super Admin can approve or reject cost inputs.' using errcode = '42501'; end if;
  select * into c from public.new_product_cost_inputs where id = p_id for update;
  if not found then raise exception 'Cost input not found.' using errcode = 'P0002'; end if;
  if c.status <> 'PENDING_VALIDATION' then raise exception 'This cost input has already been reviewed.' using errcode = 'P0001'; end if;
  if c.entered_by = v_uid then raise exception 'You cannot approve a value you entered yourself.' using errcode = '42501'; end if;
  if not p_approve and length(btrim(coalesce(p_note, ''))) < 3 then raise exception 'A reason is required to reject.' using errcode = '22023'; end if;
  update public.new_product_cost_inputs set status = case when p_approve then 'APPROVED' else 'REJECTED' end,
         reviewed_by = v_uid, reviewed_at = now(), review_note = nullif(btrim(coalesce(p_note, '')), '') where id = c.id;
  insert into public.new_product_cost_input_history (cost_input_id, product_id, event, actor_user_id, detail)
  values (c.id, c.product_id, case when p_approve then 'APPROVED' else 'REJECTED' end, v_uid, jsonb_build_object('note', nullif(btrim(coalesce(p_note, '')), '')));
end; $$;

-- ---------------------------------------------------------------------
-- 2. Opening stock (counted physical stock) — a lot + ledger RECEIVED entry; price optional (NULL = "price data missing")
-- ---------------------------------------------------------------------
create or replace function public.new_raw_opening_stock(
  p_material_key text, p_quantity numeric, p_unit_cost numeric, p_expiry_date date, p_storage_location text, p_evidence text, p_supplier_name text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; m public.new_ingredient_master%rowtype; v_lot public.new_raw_material_lots%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info_i(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can record opening stock.' using errcode = '42501'; end if;
  select * into m from public.new_ingredient_master where material_key = p_material_key;
  if not found then raise exception 'Unknown ingredient.' using errcode = 'P0002'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter the counted quantity (greater than zero).' using errcode = '22023'; end if;
  if p_unit_cost is not null and p_unit_cost <= 0 then raise exception 'Unit cost must be greater than zero, or left empty if unknown.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_evidence, ''))) < 10 then raise exception 'Evidence of the physical count (count sheet reference, date, counted by) is required.' using errcode = '22023'; end if;
  if p_expiry_date is not null and p_expiry_date < current_date then raise exception 'Expired stock cannot be recorded as usable opening stock.' using errcode = '22023'; end if;
  insert into public.new_raw_material_lots (manufacturer_user_id, supplier_name, material_name, material_key, unit, unit_cost, received_quantity, on_hand_quantity, expiry_date, storage_location)
  values (v_uid, left(btrim(coalesce(p_supplier_name, '')), 120), m.material_name, m.material_key, m.base_unit, p_unit_cost, p_quantity, 0, p_expiry_date, left(btrim(coalesce(p_storage_location, '')), 120))
  returning * into v_lot;
  perform public.new_raw_ledger_post(v_lot.id, 'RECEIVED', p_quantity, 'opening_stock', v_lot.id::text, 'Opening stock: ' || left(btrim(p_evidence), 400), v_uid);
  return jsonb_build_object('lotId', v_lot.id, 'lotCode', v_lot.lot_code, 'materialKey', v_lot.material_key, 'quantity', p_quantity, 'priced', p_unit_cost is not null);
end; $$;

-- ---------------------------------------------------------------------
-- 3. Readiness overview (read-only): one entry per product with every required item and what is missing
-- ---------------------------------------------------------------------
create or replace function public.new_admin_product_readiness()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare j jsonb;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Admin only.' using errcode = '42501'; end if;
  with base as (
    select p.id as product_id, p.name as product_name, p.category_id,
           t.id as template_id, t.status as template_status, t.shelf_life_status, t.maturation_status, t.shelf_life_days, t.maturation_days,
           (select count(*) from public.new_recipe_template_validations v where v.template_id = t.id) as validations,
           m.manufacturer_id, coalesce(nullif(mp.company_name, ''), nullif(mp.full_name, '')) as manufacturer_name, (mp.status = 'APPROVED') as manufacturer_approved,
           (select r.status from public.new_recipes r where r.product_id = p.id order by r.revision desc limit 1) as recipe_status,
           exists (select 1 from public.new_recipes r where r.product_id = p.id and r.status = 'APPROVED') as recipe_approved,
           (select count(distinct i.material_key) from public.new_recipe_template_ingredients i where i.template_id = t.id) as ingredients_total
      from public.customer_products p
      left join public.new_recipe_templates t on t.product_id = p.id
      left join public.new_product_manufacturer_map m on m.product_id = p.id
      left join public.manufacturer_profiles mp on mp.id = m.manufacturer_id
  ), calc as (
    select b.*,
      (select count(distinct i.material_key) from public.new_recipe_template_ingredients i
        where i.template_id = b.template_id and b.manufacturer_id is not null and exists (
          select 1 from public.new_raw_material_lots l where l.manufacturer_user_id = b.manufacturer_id and l.material_key = i.material_key and l.status = 'ACTIVE' and l.unit_cost is not null)) as ingredients_priced,
      (select count(distinct i.material_key) from public.new_recipe_template_ingredients i
        where i.template_id = b.template_id and b.manufacturer_id is not null and exists (
          select 1 from public.new_raw_material_lots l where l.manufacturer_user_id = b.manufacturer_id and l.material_key = i.material_key and l.status = 'ACTIVE' and l.on_hand_quantity > 0)) as ingredients_in_stock,
      exists (select 1 from public.new_product_cost_inputs c where c.product_id = b.product_id and c.cost_kind = 'PACKAGING' and c.status = 'APPROVED') as packaging_ok,
      exists (select 1 from public.new_product_cost_inputs c where c.product_id = b.product_id and c.cost_kind = 'LABOUR' and c.status = 'APPROVED') as labour_ok,
      (select count(*) from public.new_product_cost_inputs c where c.product_id = b.product_id and c.status = 'PENDING_VALIDATION') as cost_pending
    from base b
  ), items as (
    select c.*,
      jsonb_build_object(
        'shelfLifeValidated', coalesce(c.shelf_life_status = 'VALIDATED', false),
        'maturationValidated', coalesce(c.maturation_status = 'VALIDATED', false),
        'evidenceRecorded', c.validations > 0,
        'templateVerified', coalesce(c.template_status = 'VERIFIED', false),
        'manufacturerAssigned', coalesce(c.manufacturer_approved, false),
        'recipeApproved', c.recipe_approved,
        'packagingCostApproved', c.packaging_ok,
        'labourCostApproved', c.labour_ok,
        'ingredientPricesComplete', c.ingredients_total > 0 and c.ingredients_priced = c.ingredients_total,
        'openingStockPresent', c.ingredients_total > 0 and c.ingredients_in_stock = c.ingredients_total) as checks
    from calc c
  ), fin as (
    select i.*, (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_each(i.checks) e(k, v) where v = 'false'::jsonb) as missing,
           (select count(*) from jsonb_each(i.checks) e(k, v) where v = 'true'::jsonb) as done
    from items i
  )
  select jsonb_build_object(
    'summary', jsonb_build_object('products', count(*), 'readyForProduction', count(*) filter (where recipe_approved and coalesce(manufacturer_approved, false) and (checks ->> 'openingStockPresent')::boolean),
       'fullyComplete', count(*) filter (where done = 10), 'shelfLifeValidated', count(*) filter (where (checks ->> 'shelfLifeValidated')::boolean),
       'manufacturerAssigned', count(*) filter (where (checks ->> 'manufacturerAssigned')::boolean), 'recipeApproved', count(*) filter (where recipe_approved)),
    'products', coalesce(jsonb_agg(jsonb_build_object(
       'productId', product_id, 'productName', product_name, 'categoryId', category_id, 'templateId', template_id, 'templateStatus', template_status,
       'shelfLifeStatus', shelf_life_status, 'shelfLifeDays', shelf_life_days, 'maturationStatus', maturation_status, 'maturationDays', maturation_days,
       'manufacturerId', manufacturer_id, 'manufacturerName', manufacturer_name, 'manufacturerApproved', coalesce(manufacturer_approved, false), 'recipeStatus', recipe_status,
       'ingredientsTotal', ingredients_total, 'ingredientsPriced', ingredients_priced, 'ingredientsInStock', ingredients_in_stock, 'costInputsPending', cost_pending,
       'checks', checks, 'missing', missing, 'completionPct', round(100.0 * done / 10, 0),
       'readyForProduction', recipe_approved and coalesce(manufacturer_approved, false) and (checks ->> 'openingStockPresent')::boolean) order by product_name), '[]'::jsonb))
  into j from fin;
  return j;
end; $$;

-- ---------------------------------------------------------------------
-- 4. RLS and grants
-- ---------------------------------------------------------------------
alter table public.new_product_cost_inputs enable row level security;
alter table public.new_product_cost_input_history enable row level security;
revoke all on public.new_product_cost_inputs, public.new_product_cost_input_history from public, anon, authenticated;
grant select on public.new_product_cost_inputs, public.new_product_cost_input_history to authenticated;
grant all on public.new_product_cost_inputs, public.new_product_cost_input_history to service_role;
drop policy if exists pci_read on public.new_product_cost_inputs;
create policy pci_read on public.new_product_cost_inputs for select to authenticated using (public.new_pci_can_enter(product_id));
drop policy if exists pcih_read on public.new_product_cost_input_history;
create policy pcih_read on public.new_product_cost_input_history for select to authenticated using (public.new_pci_can_enter(product_id));

revoke all on function public.new_cost_input_save(text, text, text, text, numeric, text) from public, anon;
revoke all on function public.new_cost_input_review(uuid, boolean, text) from public, anon;
revoke all on function public.new_raw_opening_stock(text, numeric, numeric, date, text, text, text) from public, anon;
revoke all on function public.new_admin_product_readiness() from public, anon;
grant execute on function public.new_cost_input_save(text, text, text, text, numeric, text) to authenticated;
grant execute on function public.new_cost_input_review(uuid, boolean, text) to authenticated;
grant execute on function public.new_raw_opening_stock(text, numeric, numeric, date, text, text, text) to authenticated;
grant execute on function public.new_admin_product_readiness() to authenticated;

-- ROLLBACK (manual):
--   drop function public.new_admin_product_readiness(); drop function public.new_raw_opening_stock(text, numeric, numeric, date, text, text, text);
--   drop function public.new_cost_input_review(uuid, boolean, text); drop function public.new_cost_input_save(text, text, text, text, numeric, text);
--   drop table public.new_product_cost_input_history, public.new_product_cost_inputs; drop function public.new_pci_can_enter(text); drop function public.new_pci_guard();
