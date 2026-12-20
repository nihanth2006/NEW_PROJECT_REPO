-- new_recipe_workflow_01: recipe evidence gate, audit trail, admin validation entry, validation report, review queue.
-- Additive on top of new_mfg_03 + new_recipe_master_01. No data is rewritten; there are 0 recipes live today.
-- Rule enforced here: shelf life / maturation numbers are never invented. They enter the system only from
-- (a) a manufacturer's own submission or (b) an admin entry that carries an evidence reference + validator name,
-- and a recipe cannot be APPROVED without an evidence reference.

-- 1. Evidence on recipes -------------------------------------------------------------------------------------------
alter table public.new_recipes add column if not exists evidence_reference text not null default '';
alter table public.new_recipes add column if not exists evidence_entered_by uuid;
alter table public.new_recipes add column if not exists evidence_entered_at timestamptz;

create or replace function public.new_recipes_evidence_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'APPROVED' and (tg_op = 'INSERT' or old.status is distinct from 'APPROVED')
     and length(btrim(coalesce(new.evidence_reference, ''))) < 10 then
    raise exception 'A recipe cannot be approved without an evidence reference for its shelf life and maturation (at least 10 characters).' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.new_recipes_evidence_guard() from public, anon, authenticated;
drop trigger if exists new_recipes_evidence_guard_trg on public.new_recipes;
create trigger new_recipes_evidence_guard_trg before insert or update on public.new_recipes
  for each row execute function public.new_recipes_evidence_guard();

create or replace function public.new_recipe_set_evidence(p_recipe_id uuid, p_evidence text)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.new_recipes%rowtype; v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if length(btrim(coalesce(p_evidence, ''))) < 10 then
    raise exception 'Describe the evidence (lab report, supplier spec or trial record reference) in at least 10 characters.' using errcode = '22023';
  end if;
  select * into r from public.new_recipes where id = p_recipe_id for update;
  if not found then raise exception 'Recipe not found.' using errcode = 'P0002'; end if;
  if r.manufacturer_user_id = v_uid then
    if r.status <> 'DRAFT' then raise exception 'Evidence can be edited only while the recipe is a draft.' using errcode = 'P0001'; end if;
  elsif public.is_admin() then
    if r.status not in ('DRAFT', 'SUBMITTED') then raise exception 'Evidence can be edited only on a draft or submitted recipe.' using errcode = 'P0001'; end if;
  else
    raise exception 'Recipe not found.' using errcode = 'P0002';
  end if;
  update public.new_recipes set evidence_reference = left(btrim(p_evidence), 1000), evidence_entered_by = v_uid,
         evidence_entered_at = now(), updated_at = now() where id = p_recipe_id;
end $$;

-- 2. Recipe audit trail (append-only, written by triggers so every path is recorded) ---------------------------------
create table if not exists public.new_recipe_audit (
  id bigint generated always as identity primary key,
  recipe_id uuid not null,
  product_id text not null,
  manufacturer_user_id uuid not null,
  revision integer,
  event text not null,
  from_status text,
  to_status text,
  detail jsonb not null default '{}'::jsonb,
  actor uuid,
  actor_role text not null default 'system',
  created_at timestamptz not null default now()
);
create index if not exists new_recipe_audit_recipe_idx on public.new_recipe_audit(recipe_id, created_at);
create index if not exists new_recipe_audit_product_idx on public.new_recipe_audit(product_id, created_at desc);
alter table public.new_recipe_audit enable row level security;
revoke all on public.new_recipe_audit from anon, authenticated;
grant select on public.new_recipe_audit to authenticated;
grant all on public.new_recipe_audit to service_role;
drop policy if exists recipe_audit_read on public.new_recipe_audit;
create policy recipe_audit_read on public.new_recipe_audit for select to authenticated
  using ((select public.is_admin()) or manufacturer_user_id = (select auth.uid()));

create or replace function public.new_recipe_audit_immutable() returns trigger
language plpgsql set search_path = '' as $$ begin raise exception 'Recipe audit is append-only' using errcode = '42501'; end $$;
revoke execute on function public.new_recipe_audit_immutable() from public, anon, authenticated;
drop trigger if exists new_recipe_audit_immutable_trg on public.new_recipe_audit;
create trigger new_recipe_audit_immutable_trg before update or delete on public.new_recipe_audit
  for each row execute function public.new_recipe_audit_immutable();

create or replace function public.new_recipe_audit_actor() returns text
language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is null then 'system' when public.is_admin() then 'admin' else 'manufacturer' end;
$$;
revoke execute on function public.new_recipe_audit_actor() from public, anon, authenticated;

create or replace function public.new_recipes_audit_writer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := (select auth.uid()); v_role text := public.new_recipe_audit_actor();
begin
  if tg_op = 'INSERT' then
    insert into public.new_recipe_audit(recipe_id, product_id, manufacturer_user_id, revision, event, to_status, detail, actor, actor_role)
    values (new.id, new.product_id, new.manufacturer_user_id, new.revision, 'CREATED', new.status,
            jsonb_build_object('shelfLifeDays', new.shelf_life_days, 'maturationDays', new.maturation_days), v_actor, v_role);
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.new_recipe_audit(recipe_id, product_id, manufacturer_user_id, revision, event, from_status, to_status, detail, actor, actor_role)
    values (new.id, new.product_id, new.manufacturer_user_id, new.revision, 'STATUS_CHANGED', old.status, new.status,
            jsonb_strip_nulls(jsonb_build_object('rejectionReason', new.rejection_reason,
              'evidenceReference', case when new.status = 'APPROVED' then new.evidence_reference end)), v_actor, v_role);
  end if;
  if new.shelf_life_days is distinct from old.shelf_life_days or new.maturation_days is distinct from old.maturation_days then
    insert into public.new_recipe_audit(recipe_id, product_id, manufacturer_user_id, revision, event, detail, actor, actor_role)
    values (new.id, new.product_id, new.manufacturer_user_id, new.revision, 'VALIDATION_VALUES_CHANGED',
            jsonb_build_object('shelfLifeDays', jsonb_build_array(old.shelf_life_days, new.shelf_life_days),
                               'maturationDays', jsonb_build_array(old.maturation_days, new.maturation_days)), v_actor, v_role);
  end if;
  if new.evidence_reference is distinct from old.evidence_reference then
    insert into public.new_recipe_audit(recipe_id, product_id, manufacturer_user_id, revision, event, detail, actor, actor_role)
    values (new.id, new.product_id, new.manufacturer_user_id, new.revision, 'EVIDENCE_SET',
            jsonb_build_object('evidenceReference', new.evidence_reference), v_actor, v_role);
  end if;
  return null;
end $$;
revoke execute on function public.new_recipes_audit_writer() from public, anon, authenticated;
drop trigger if exists new_recipes_audit_trg on public.new_recipes;
create trigger new_recipes_audit_trg after insert or update on public.new_recipes
  for each row execute function public.new_recipes_audit_writer();

create or replace function public.new_recipe_ingredients_audit_writer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.new_recipes%rowtype; v_rid uuid := coalesce(new.recipe_id, old.recipe_id);
begin
  select * into r from public.new_recipes where id = v_rid;
  if not found then return null; end if;   -- recipe being deleted (cascade)
  insert into public.new_recipe_audit(recipe_id, product_id, manufacturer_user_id, revision, event, detail, actor, actor_role)
  values (r.id, r.product_id, r.manufacturer_user_id, r.revision,
          case tg_op when 'INSERT' then 'INGREDIENT_ADDED' when 'UPDATE' then 'INGREDIENT_CHANGED' else 'INGREDIENT_REMOVED' end,
          jsonb_build_object('materialKey', coalesce(new.material_key, old.material_key),
                             'quantityPerKg', jsonb_build_array(old.quantity_per_kg, new.quantity_per_kg)),
          (select auth.uid()), public.new_recipe_audit_actor());
  return null;
end $$;
revoke execute on function public.new_recipe_ingredients_audit_writer() from public, anon, authenticated;
drop trigger if exists new_recipe_ingredients_audit_trg on public.new_recipe_ingredients;
create trigger new_recipe_ingredients_audit_trg after insert or update or delete on public.new_recipe_ingredients
  for each row execute function public.new_recipe_ingredients_audit_writer();

-- 3. Admin entry of validated template values (with evidence) ---------------------------------------------------------
create table if not exists public.new_recipe_template_validations (
  id bigint generated always as identity primary key,
  template_id uuid not null references public.new_recipe_templates(id),
  product_id text not null,
  shelf_life_days integer check (shelf_life_days between 1 and 1095),
  maturation_days integer check (maturation_days between 0 and 365),
  evidence_reference text not null check (length(btrim(evidence_reference)) >= 10),
  validated_by_name text not null check (length(btrim(validated_by_name)) >= 3),
  entered_by uuid not null,
  entered_at timestamptz not null default now(),
  check (shelf_life_days is not null or maturation_days is not null)
);
create index if not exists new_rtv_template_idx on public.new_recipe_template_validations(template_id, entered_at desc);
alter table public.new_recipe_template_validations enable row level security;
revoke all on public.new_recipe_template_validations from anon, authenticated;
grant select on public.new_recipe_template_validations to authenticated;
grant all on public.new_recipe_template_validations to service_role;
drop policy if exists rtv_read on public.new_recipe_template_validations;
create policy rtv_read on public.new_recipe_template_validations for select to authenticated using ((select public.is_admin()));
drop trigger if exists new_rtv_immutable_trg on public.new_recipe_template_validations;
create trigger new_rtv_immutable_trg before update or delete on public.new_recipe_template_validations
  for each row execute function public.new_recipe_audit_immutable();

create or replace function public.new_admin_template_set_validation(
  p_template_id uuid, p_shelf_life_days integer, p_maturation_days integer, p_evidence_reference text, p_validated_by_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.new_recipe_templates%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Only an administrator can record validated values.' using errcode = '42501'; end if;
  if p_shelf_life_days is null and p_maturation_days is null then raise exception 'Enter a shelf life, a maturation period, or both.' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_evidence_reference, ''))) < 10 then raise exception 'Evidence reference (report number, document title, date) is required (at least 10 characters).' using errcode = '22023'; end if;
  if length(btrim(coalesce(p_validated_by_name, ''))) < 3 then raise exception 'Name of the food technologist or laboratory that validated the values is required.' using errcode = '22023'; end if;
  select * into t from public.new_recipe_templates where id = p_template_id for update;
  if not found then raise exception 'Template not found.' using errcode = 'P0002'; end if;
  if t.status not in ('DRAFT', 'UNDER_REVIEW') then raise exception 'A verified or retired template is read-only. Create a new template version instead.' using errcode = 'P0001'; end if;
  insert into public.new_recipe_template_validations(template_id, product_id, shelf_life_days, maturation_days, evidence_reference, validated_by_name, entered_by)
  values (t.id, t.product_id, p_shelf_life_days, p_maturation_days, btrim(p_evidence_reference), btrim(p_validated_by_name), auth.uid());
  update public.new_recipe_templates set
    shelf_life_days = coalesce(p_shelf_life_days, shelf_life_days),
    shelf_life_status = case when coalesce(p_shelf_life_days, shelf_life_days) is not null then 'VALIDATED' else shelf_life_status end,
    maturation_days = coalesce(p_maturation_days, maturation_days),
    maturation_status = case when coalesce(p_maturation_days, maturation_days) is not null then 'VALIDATED' else maturation_status end,
    status = 'UNDER_REVIEW', updated_at = now()
  where id = t.id;
end $$;

-- A template can be VERIFIED only when both values are validated.
create or replace function public.new_recipe_template_verify(p_template_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.new_recipe_templates%rowtype;
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Only an administrator can verify templates.' using errcode = '42501'; end if;
  select * into t from public.new_recipe_templates where id = p_template_id for update;
  if not found or t.status not in ('DRAFT', 'UNDER_REVIEW') then raise exception 'Template not found or not verifiable.' using errcode = 'P0002'; end if;
  if t.shelf_life_status <> 'VALIDATED' or t.maturation_status <> 'VALIDATED' then
    raise exception 'Record validated shelf life and maturation (with evidence) before verifying this template.' using errcode = 'P0001';
  end if;
  update public.new_recipe_templates set status = 'VERIFIED', verified_by = auth.uid(), verified_at = now() where id = p_template_id;
end $$;

-- 4. Validation report: what is still missing before a recipe may be approved -----------------------------------------
create or replace function public.new_recipe_validation_report(p_recipe_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r public.new_recipes%rowtype; d public.new_recipe_details%rowtype; v_checks jsonb := '[]'::jsonb; v_n int; v_bad int; v_oil int; v_oil_generic int;
begin
  select * into r from public.new_recipes where id = p_recipe_id;
  if not found or not (r.manufacturer_user_id = (select auth.uid()) or public.is_admin()) then raise exception 'Recipe not found.' using errcode = 'P0002'; end if;
  select * into d from public.new_recipe_details where recipe_id = r.id;
  select count(*) into v_n from public.new_recipe_ingredients where recipe_id = r.id;
  select count(*) into v_bad from public.new_recipe_ingredients i
   where not exists (select 1 from public.new_ingredient_master m where m.material_key = i.material_key and m.status = 'ACTIVE');
  select count(*) filter (where m.category ilike '%oil%'), count(*) filter (where m.category ilike '%oil%' and i.material_key in ('oil', 'edible oil', 'cooking oil', 'refined oil', 'vegetable oil'))
    into v_oil, v_oil_generic
    from public.new_recipe_ingredients i join public.new_ingredient_master m on m.material_key = i.material_key where i.recipe_id = r.id;
  v_checks := jsonb_build_array(
    jsonb_build_object('key','ingredients_present','ok', v_n > 0, 'message', case when v_n > 0 then v_n || ' ingredients' else 'No ingredients' end),
    jsonb_build_object('key','ingredients_in_master','ok', v_bad = 0, 'message', case when v_bad = 0 then 'All ingredients exist in the ingredient master' else v_bad || ' ingredient(s) are missing from the ingredient master' end),
    jsonb_build_object('key','quantities_positive','ok', not exists (select 1 from public.new_recipe_ingredients where recipe_id = r.id and quantity_per_kg <= 0), 'message', 'All quantities are positive (per kg of finished pickle)'),
    jsonb_build_object('key','units_kg','ok', not exists (select 1 from public.new_recipe_ingredients where recipe_id = r.id and unit <> 'kg'), 'message', 'All units are kg'),
    jsonb_build_object('key','shelf_life_validated','ok', r.shelf_life_days is not null, 'message', case when r.shelf_life_days is not null then r.shelf_life_days || ' days entered' else 'PENDING VALIDATION: shelf life has not been entered' end),
    jsonb_build_object('key','maturation_validated','ok', r.maturation_days is not null, 'message', case when r.maturation_days is not null then r.maturation_days || ' days entered' else 'PENDING VALIDATION: maturation period has not been entered' end),
    jsonb_build_object('key','evidence_reference','ok', length(btrim(r.evidence_reference)) >= 10, 'message', case when length(btrim(r.evidence_reference)) >= 10 then 'Evidence recorded' else 'No evidence reference for the shelf life / maturation values' end),
    jsonb_build_object('key','preparation_steps','ok', coalesce(jsonb_array_length(d.process), 0) > 0 or length(btrim(r.process_notes)) > 0, 'message', 'Preparation instructions present'),
    jsonb_build_object('key','oil_specified','ok', v_oil > 0 and v_oil_generic = 0, 'message', case when v_oil = 0 then 'No oil ingredient found' when v_oil_generic > 0 then 'Oil is listed generically; specify the oil type before approval' else 'Oil type specified' end),
    jsonb_build_object('key','preservation_requirements','ok', coalesce(d.packaging_storage, '{}'::jsonb) <> '{}'::jsonb, 'message', case when coalesce(d.packaging_storage, '{}'::jsonb) <> '{}'::jsonb then 'Packaging and storage requirements present' else 'Packaging / storage / preservation requirements are missing' end),
    jsonb_build_object('key','food_safety_section','ok', coalesce(d.food_safety, '{}'::jsonb) <> '{}'::jsonb, 'message', case when coalesce(d.food_safety, '{}'::jsonb) <> '{}'::jsonb then 'Food-safety section present (needs food technologist validation)' else 'Food-safety section is missing' end));
  return jsonb_build_object('recipeId', r.id, 'status', r.status, 'checks', v_checks,
    'readyForApproval', not exists (select 1 from jsonb_array_elements(v_checks) c where not (c ->> 'ok')::boolean));
end $$;

-- 5. Admin review queue ----------------------------------------------------------------------------------------------
create or replace function public.new_admin_recipe_queue(p_status text default 'SUBMITTED')
returns table(recipe_id uuid, product_id text, product_name text, manufacturer_id uuid, manufacturer_name text, revision integer, status text,
              shelf_life_days integer, maturation_days integer, evidence_reference text, submitted_at timestamptz, rejection_reason text,
              ingredients jsonb, process_notes text, template_code text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin only' using errcode = '42501'; end if;
  if p_status not in ('DRAFT','SUBMITTED','APPROVED','REJECTED','ARCHIVED') then raise exception 'Unknown status' using errcode = '22023'; end if;
  return query
  select r.id, r.product_id, p.name, r.manufacturer_user_id, coalesce(nullif(mp.company_name, ''), mp.full_name), r.revision, r.status,
         r.shelf_life_days, r.maturation_days, r.evidence_reference, r.submitted_at, r.rejection_reason,
         (select coalesce(jsonb_agg(jsonb_build_object('materialName', i.material_name, 'quantityPerKg', i.quantity_per_kg, 'unit', i.unit) order by i.material_name), '[]'::jsonb)
            from new_recipe_ingredients i where i.recipe_id = r.id),
         r.process_notes, t.template_code
    from new_recipes r join customer_products p on p.id = r.product_id
    left join manufacturer_profiles mp on mp.id = r.manufacturer_user_id
    left join new_recipe_details d on d.recipe_id = r.id left join new_recipe_templates t on t.id = d.template_id
   where r.status = p_status order by coalesce(r.submitted_at, r.created_at);
end $$;

-- 6. Never turn an unknown maturation into 0 days. new_recipe_save used coalesce(p_maturation_days, 0), which would
--    make a missing value look VALIDATED. Patch the live definition in place (text replace on the stored body).
do $$
declare d text;
begin
  d := pg_get_functiondef('public.new_recipe_save(text,integer,integer,text,jsonb)'::regprocedure);
  if d like '%coalesce(p_maturation_days, 0)%' then
    d := replace(d, 'coalesce(p_maturation_days, 0)', 'p_maturation_days');
    execute d;
  end if;
end $$;

revoke execute on function public.new_recipe_set_evidence(uuid, text) from public, anon;
revoke execute on function public.new_admin_template_set_validation(uuid, integer, integer, text, text) from public, anon;
revoke execute on function public.new_recipe_validation_report(uuid) from public, anon;
revoke execute on function public.new_admin_recipe_queue(text) from public, anon;
revoke execute on function public.new_recipe_template_verify(uuid) from public, anon;
grant execute on function public.new_recipe_set_evidence(uuid, text) to authenticated;
grant execute on function public.new_admin_template_set_validation(uuid, integer, integer, text, text) to authenticated;
grant execute on function public.new_recipe_validation_report(uuid) to authenticated;
grant execute on function public.new_admin_recipe_queue(text) to authenticated;
grant execute on function public.new_recipe_template_verify(uuid) to authenticated;

/* ---- ROLLBACK ----
drop function if exists public.new_admin_recipe_queue(text);
drop function if exists public.new_recipe_validation_report(uuid);
drop function if exists public.new_admin_template_set_validation(uuid, integer, integer, text, text);
drop function if exists public.new_recipe_set_evidence(uuid, text);
drop trigger if exists new_recipe_ingredients_audit_trg on public.new_recipe_ingredients;
drop trigger if exists new_recipes_audit_trg on public.new_recipes;
drop trigger if exists new_recipes_evidence_guard_trg on public.new_recipes;
-- restore the old new_recipe_save maturation default by re-running new_mfg_03_recipes_production_qc.sql's function body
-- restore the previous verify (no validated-values requirement): re-run new_recipe_master_01_schema.sql section for new_recipe_template_verify
-- audit + validation tables are append-only data; drop only with explicit approval:
-- drop table public.new_recipe_audit; drop table public.new_recipe_template_validations;
-- alter table public.new_recipes drop column evidence_reference, drop column evidence_entered_by, drop column evidence_entered_at;
*/
