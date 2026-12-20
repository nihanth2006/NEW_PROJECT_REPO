-- =====================================================================
-- new_recipe_master_01_schema.sql   (PROPOSED - NOT APPLIED)
-- Recipe master: ingredient master, manufacturer-independent recipe
-- template library, per-recipe details, and nullable shelf life/maturation
-- (decisions D1-D5, approved). Additive only: no table, column or row is
-- dropped, and no existing function is rewritten.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Ingredient master (D4). Key = lower(name), the same identity used by
--    new_recipe_ingredients.material_key, raw lots and purchase orders.
-- ---------------------------------------------------------------------
create table if not exists public.new_ingredient_master (
  material_key text primary key check (material_key = lower(material_key) and length(btrim(material_key)) > 0),
  material_name text not null,
  category text not null,
  base_unit text not null default 'kg',
  purchase_unit text not null default 'kg',
  density_g_per_ml numeric check (density_g_per_ml is null or density_g_per_ml > 0),
  prep_loss_assumed numeric not null default 0 check (prep_loss_assumed >= 0 and prep_loss_assumed < 1),
  allergens text[] not null default '{}',
  storage_note text,
  food_safety_note text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Recipe template library (D1). Not owned by any manufacturer.
--    A template is never an approved production recipe: it is a starting
--    point that is copied into a manufacturer's own DRAFT.
-- ---------------------------------------------------------------------
create table if not exists public.new_recipe_templates (
  id uuid primary key default gen_random_uuid(),
  product_id text not null references public.customer_products(id),
  template_code text not null,
  version integer not null default 1 check (version >= 1),
  status text not null default 'DRAFT' check (status in ('DRAFT','UNDER_REVIEW','VERIFIED','RETIRED')),
  classification text not null check (classification in ('VEGETARIAN','NON_VEGETARIAN')),
  shelf_life_status text not null default 'PENDING_VALIDATION' check (shelf_life_status in ('PENDING_VALIDATION','VALIDATED')),
  maturation_status text not null default 'PENDING_VALIDATION' check (maturation_status in ('PENDING_VALIDATION','VALIDATED')),
  shelf_life_days integer check (shelf_life_days between 1 and 1095),
  maturation_days integer check (maturation_days between 0 and 365),
  basic_info jsonb not null default '{}'::jsonb,   -- description, taste profile, spice/sour/oil level, family
  yield_info jsonb not null default '{}'::jsonb,   -- gross/finished totals, yield %, losses, scaling 5..100 kg
  process jsonb not null default '[]'::jsonb,      -- step-by-step process (16 phases, inapplicable steps omitted)
  special_instructions jsonb not null default '[]'::jsonb,
  quality_control jsonb not null default '[]'::jsonb,
  packaging_storage jsonb not null default '{}'::jsonb,
  food_safety jsonb not null default '{}'::jsonb,  -- allergens, CCPs, non-veg controls
  version_log jsonb not null default '[]'::jsonb,  -- revision reason, ingredient/process changes, audit history
  verified_by uuid references auth.users(id),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, version),
  unique (template_code, version),
  check (status <> 'VERIFIED' or (verified_by is not null and verified_at is not null)),
  check (shelf_life_status <> 'VALIDATED' or shelf_life_days is not null),
  check (maturation_status <> 'VALIDATED' or maturation_days is not null)
);

create table if not exists public.new_recipe_template_ingredients (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.new_recipe_templates(id) on delete cascade,
  material_key text not null references public.new_ingredient_master(material_key),
  material_name text not null,
  quantity_per_kg numeric not null check (quantity_per_kg > 0),   -- GROSS purchase kg per 1 kg finished product (what MRP needs)
  unit text not null default 'kg',
  finished_g_per_kg numeric not null check (finished_g_per_kg > 0),
  prep_loss numeric not null default 0 check (prep_loss >= 0 and prep_loss < 1),
  process_loss numeric not null default 0 check (process_loss >= 0 and process_loss < 1),
  mandatory boolean not null default true,
  is_main boolean not null default false,
  on_live_label boolean not null default false,
  sort_order integer not null default 0,
  unique (template_id, material_key)
);
create index if not exists new_recipe_template_ingredients_tpl_idx on public.new_recipe_template_ingredients(template_id);
create index if not exists new_recipe_templates_product_idx on public.new_recipe_templates(product_id);

-- ---------------------------------------------------------------------
-- 3. Per-recipe details (D3): the rich sections that process_notes
--    (2,000 chars) cannot hold. 1:1 with new_recipes.
-- ---------------------------------------------------------------------
create table if not exists public.new_recipe_details (
  recipe_id uuid primary key references public.new_recipes(id) on delete cascade,
  template_id uuid references public.new_recipe_templates(id),
  basic_info jsonb not null default '{}'::jsonb,
  yield_info jsonb not null default '{}'::jsonb,
  process jsonb not null default '[]'::jsonb,
  special_instructions jsonb not null default '[]'::jsonb,
  quality_control jsonb not null default '[]'::jsonb,
  packaging_storage jsonb not null default '{}'::jsonb,
  food_safety jsonb not null default '{}'::jsonb,
  revision_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. Shelf life / maturation may be unknown (D2, option B).
--    Existing CHECK ranges still apply to any non-null value.
-- ---------------------------------------------------------------------
alter table public.new_recipes alter column shelf_life_days drop not null;
alter table public.new_recipes alter column maturation_days drop not null;
alter table public.new_recipes alter column maturation_days drop default;
alter table public.new_recipes add column if not exists shelf_life_status text not null default 'VALIDATED'
  check (shelf_life_status in ('PENDING_VALIDATION','VALIDATED'));

-- Keep the status honest: it is derived from whether the values exist.
create or replace function public.new_recipes_validation_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.shelf_life_status := case when new.shelf_life_days is null or new.maturation_days is null
                                then 'PENDING_VALIDATION' else 'VALIDATED' end;
  -- A recipe whose shelf life / maturation is not validated can be saved as a DRAFT only.
  if new.shelf_life_status = 'PENDING_VALIDATION' and new.status in ('SUBMITTED','APPROVED')
     and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    raise exception 'Shelf life and maturation must be validated before a recipe can be submitted or approved.' using errcode = 'P0001';
  end if;
  return new;
end; $$;
drop trigger if exists new_recipes_validation_guard_trg on public.new_recipes;
create trigger new_recipes_validation_guard_trg before insert or update on public.new_recipes
  for each row execute function public.new_recipes_validation_guard();

-- An approved template version is immutable; a change is a new version row.
create or replace function public.new_recipe_templates_immutable_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'VERIFIED' then raise exception 'A verified template cannot be deleted. Retire it and create a new version.' using errcode = 'P0001'; end if;
    return old;
  end if;
  if old.status = 'VERIFIED' and (new.status not in ('VERIFIED','RETIRED')
       or (to_jsonb(new) - 'status' - 'updated_at') is distinct from (to_jsonb(old) - 'status' - 'updated_at')) then
    raise exception 'A verified template is read-only. Create a new version instead.' using errcode = 'P0001';
  end if;
  new.updated_at := now();
  return new;
end; $$;
drop trigger if exists new_recipe_templates_immutable_trg on public.new_recipe_templates;
create trigger new_recipe_templates_immutable_trg before update or delete on public.new_recipe_templates
  for each row execute function public.new_recipe_templates_immutable_guard();

create or replace function public.new_recipe_template_ingredients_guard()
returns trigger language plpgsql set search_path = '' as $$
declare v_status text;
begin
  select status into v_status from public.new_recipe_templates
   where id = coalesce(case when tg_op = 'DELETE' then old.template_id else new.template_id end, new.template_id);
  if v_status = 'VERIFIED' then raise exception 'A verified template is read-only. Create a new version instead.' using errcode = 'P0001'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end; $$;
drop trigger if exists new_recipe_template_ingredients_guard_trg on public.new_recipe_template_ingredients;
create trigger new_recipe_template_ingredients_guard_trg before update or delete on public.new_recipe_template_ingredients
  for each row execute function public.new_recipe_template_ingredients_guard();

-- ---------------------------------------------------------------------
-- 5. Row level security
-- ---------------------------------------------------------------------
alter table public.new_ingredient_master enable row level security;
alter table public.new_recipe_templates enable row level security;
alter table public.new_recipe_template_ingredients enable row level security;
alter table public.new_recipe_details enable row level security;

drop policy if exists ingredient_master_read on public.new_ingredient_master;
create policy ingredient_master_read on public.new_ingredient_master for select to authenticated
  using ((select public.is_admin()) or coalesce((select a.approved from public.new_mfg_manufacturer_info((select auth.uid())) a), false));

drop policy if exists recipe_tpl_read on public.new_recipe_templates;
create policy recipe_tpl_read on public.new_recipe_templates for select to authenticated
  using ((select public.is_admin()) or coalesce((select a.approved from public.new_mfg_manufacturer_info((select auth.uid())) a), false));

drop policy if exists recipe_tpl_ing_read on public.new_recipe_template_ingredients;
create policy recipe_tpl_ing_read on public.new_recipe_template_ingredients for select to authenticated
  using ((select public.is_admin()) or coalesce((select a.approved from public.new_mfg_manufacturer_info((select auth.uid())) a), false));

drop policy if exists recipe_details_read on public.new_recipe_details;
create policy recipe_details_read on public.new_recipe_details for select to authenticated
  using (exists (select 1 from public.new_recipes r where r.id = recipe_id
                 and (r.manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))));

-- Reads only; every write goes through a security definer function or service_role.
grant select on public.new_ingredient_master, public.new_recipe_templates,
  public.new_recipe_template_ingredients, public.new_recipe_details to authenticated;
grant all on public.new_ingredient_master, public.new_recipe_templates,
  public.new_recipe_template_ingredients, public.new_recipe_details to service_role;

-- ---------------------------------------------------------------------
-- 6. Copy a template into the caller's own DRAFT. Delegates to the existing
--    new_recipe_save, so approved-manufacturer, product-assignment, SUBMITTED
--    lock and revisioning rules all still apply. Shelf life stays NULL
--    (PENDING_VALIDATION) until the manufacturer enters validated values.
-- ---------------------------------------------------------------------
create or replace function public.new_recipe_from_template(p_template_id uuid, p_revision_reason text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare t public.new_recipe_templates%rowtype; v_id uuid; v_ings jsonb; v_notes text;
begin
  if auth.uid() is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into t from public.new_recipe_templates where id = p_template_id;
  if not found or t.status = 'RETIRED' then raise exception 'Template not found.' using errcode = 'P0002'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('materialName', i.material_name, 'quantityPerKg', i.quantity_per_kg, 'unit', i.unit)
                            order by i.sort_order), '[]'::jsonb)
    into v_ings from public.new_recipe_template_ingredients i where i.template_id = t.id;
  v_notes := 'Copied from template ' || t.template_code || ' v' || t.version || ' (' || t.status || '). Full process, QC and safety data are in recipe details. Shelf life PENDING_VALIDATION.';
  v_id := public.new_recipe_save(t.product_id, t.shelf_life_days, t.maturation_days, v_notes, v_ings);
  insert into public.new_recipe_details (recipe_id, template_id, basic_info, yield_info, process, special_instructions,
      quality_control, packaging_storage, food_safety, revision_reason)
  values (v_id, t.id, t.basic_info, t.yield_info, t.process, t.special_instructions, t.quality_control,
      t.packaging_storage, t.food_safety, left(coalesce(p_revision_reason, 'Copied from template'), 500))
  on conflict (recipe_id) do update set template_id = excluded.template_id, basic_info = excluded.basic_info,
      yield_info = excluded.yield_info, process = excluded.process, special_instructions = excluded.special_instructions,
      quality_control = excluded.quality_control, packaging_storage = excluded.packaging_storage,
      food_safety = excluded.food_safety, revision_reason = excluded.revision_reason, updated_at = now();
  return v_id;
end; $$;

-- Admin-only: mark a template VERIFIED (food technologist sign-off recorded by the admin).
create or replace function public.new_recipe_template_verify(p_template_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Only an administrator can verify templates.' using errcode = '42501'; end if;
  update public.new_recipe_templates set status = 'VERIFIED', verified_by = auth.uid(), verified_at = now()
   where id = p_template_id and status in ('DRAFT','UNDER_REVIEW');
  if not found then raise exception 'Template not found or not verifiable.' using errcode = 'P0002'; end if;
end; $$;

revoke all on function public.new_recipe_from_template(uuid, text) from public, anon;
revoke all on function public.new_recipe_template_verify(uuid) from public, anon;
revoke all on function public.new_recipes_validation_guard() from public, anon, authenticated;
revoke all on function public.new_recipe_templates_immutable_guard() from public, anon, authenticated;
revoke all on function public.new_recipe_template_ingredients_guard() from public, anon, authenticated;
grant execute on function public.new_recipe_from_template(uuid, text) to authenticated;
grant execute on function public.new_recipe_template_verify(uuid) to authenticated;
