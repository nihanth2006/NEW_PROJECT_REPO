-- PicklePro · Stage 1 · preservation / maturation records + delivery-history integrity.
-- STATUS: PROPOSED. Not applied to live Supabase. Apply only after explicit approval.
-- Depends on: new_mfg_03 (production batches, recipe snapshots, QC, finished stock), new_customer_04/05 (fulfilments, status history).
-- Design notes
--  * Delivery workflow for customer orders already exists (new_update_fulfillment_status: transition matrix, courier required at dispatch,
--    delivery-confirmation source required, append-only grants, notifications). This migration only adds trigger-level immutability of its history.
--  * The preservation record is created automatically for every production batch and is linked to the exact approved recipe snapshot.
--    Nothing is defaulted: requirements are copied from the snapshot only where the snapshot holds a value.
--  * Finished stock cannot be released (rows in new_finished_batch_stock) until the maturation record is completed.

-- ---------------------------------------------------------------------
-- 1. Immutable order status history (delivery audit trail)
-- ---------------------------------------------------------------------
create or replace function public.new_append_only_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception '% is append-only; % is not permitted.', tg_table_name, tg_op using errcode = '42501';
end; $$;
revoke all on function public.new_append_only_guard() from public, anon, authenticated;

drop trigger if exists new_order_status_history_append_only on public.new_order_status_history;
create trigger new_order_status_history_append_only before update or delete on public.new_order_status_history
  for each row execute function public.new_append_only_guard();
drop trigger if exists new_order_status_history_no_truncate on public.new_order_status_history;
create trigger new_order_status_history_no_truncate before truncate on public.new_order_status_history
  for each statement execute function public.new_append_only_guard();

-- ---------------------------------------------------------------------
-- 2. Preservation / maturation records
-- ---------------------------------------------------------------------
create table if not exists public.new_batch_preservation (
  batch_id uuid primary key references public.new_production_batches(id) on delete restrict,
  manufacturer_user_id uuid not null,
  product_id text not null,
  recipe_id uuid not null,
  recipe_snapshot_id uuid not null,
  preservation_start_date date not null,
  requirements jsonb not null default '{}'::jsonb,
  status text not null default 'PRESERVING' check (status in ('PRESERVING','MATURATION_COMPLETE')),
  completed_on date,
  completed_by uuid,
  completion_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'PRESERVING' and completed_on is null and completed_by is null)
      or (status = 'MATURATION_COMPLETE' and completed_on is not null and completed_by is not null))
);
create index if not exists new_batch_preservation_owner_idx on public.new_batch_preservation (manufacturer_user_id, status);

create table if not exists public.new_batch_preservation_observations (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.new_batch_preservation(batch_id) on delete restrict,
  observed_on date not null default current_date,
  observer_user_id uuid not null,
  observation text not null check (length(btrim(observation)) >= 3),
  temperature_c numeric check (temperature_c between -50 and 100),
  humidity_pct numeric check (humidity_pct between 0 and 100),
  ph_value numeric check (ph_value between 0 and 14),
  container_ok boolean,
  created_at timestamptz not null default now()
);
create index if not exists new_batch_preservation_obs_idx on public.new_batch_preservation_observations (batch_id, observed_on);

create table if not exists public.new_batch_preservation_audit (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  event text not null,
  actor_user_id uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists new_batch_preservation_audit_idx on public.new_batch_preservation_audit (batch_id, created_at);

-- append-only tables
drop trigger if exists new_bpo_append_only on public.new_batch_preservation_observations;
create trigger new_bpo_append_only before update or delete on public.new_batch_preservation_observations
  for each row execute function public.new_append_only_guard();
drop trigger if exists new_bpa_append_only on public.new_batch_preservation_audit;
create trigger new_bpa_append_only before update or delete on public.new_batch_preservation_audit
  for each row execute function public.new_append_only_guard();

-- the record itself: no deletes; once complete it never changes; only completion fields may change while open
create or replace function public.new_bp_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Preservation records cannot be deleted.' using errcode = '42501'; end if;
  if old.status = 'MATURATION_COMPLETE' then raise exception 'A completed preservation record cannot be changed.' using errcode = '42501'; end if;
  if new.batch_id <> old.batch_id or new.manufacturer_user_id <> old.manufacturer_user_id or new.product_id <> old.product_id
     or new.recipe_id <> old.recipe_id or new.recipe_snapshot_id <> old.recipe_snapshot_id
     or new.preservation_start_date <> old.preservation_start_date or new.requirements <> old.requirements then
    raise exception 'Linked recipe, batch and captured requirements are fixed once the record is created.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end; $$;
revoke all on function public.new_bp_guard() from public, anon, authenticated;
drop trigger if exists new_bp_guard_trg on public.new_batch_preservation;
create trigger new_bp_guard_trg before update or delete on public.new_batch_preservation for each row execute function public.new_bp_guard();

-- automatic creation with every production batch (copies only what the approved snapshot holds; never invents values)
create or replace function public.new_bp_create_for_batch()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s jsonb; v_req jsonb;
begin
  select snapshot into s from public.new_recipe_snapshots where id = new.recipe_snapshot_id;
  v_req := jsonb_strip_nulls(jsonb_build_object(
    'processNotes', nullif(btrim(coalesce(s ->> 'processNotes', '')), ''),
    'shelfLifeDays', s -> 'shelfLifeDays',
    'maturationDays', s -> 'maturationDays'));
  insert into public.new_batch_preservation (batch_id, manufacturer_user_id, product_id, recipe_id, recipe_snapshot_id, preservation_start_date, requirements)
  values (new.id, new.manufacturer_user_id, new.product_id, new.recipe_id, new.recipe_snapshot_id, new.production_date, coalesce(v_req, '{}'::jsonb));
  insert into public.new_batch_preservation_audit (batch_id, event, actor_user_id, detail)
  values (new.id, 'CREATED', new.started_by, jsonb_build_object('recipeSnapshotId', new.recipe_snapshot_id));
  return new;
end; $$;
revoke all on function public.new_bp_create_for_batch() from public, anon, authenticated;
drop trigger if exists new_bp_create_trg on public.new_production_batches;
create trigger new_bp_create_trg after insert on public.new_production_batches for each row execute function public.new_bp_create_for_batch();

-- backfill any existing batches (open records; nothing is marked complete on their behalf)
insert into public.new_batch_preservation (batch_id, manufacturer_user_id, product_id, recipe_id, recipe_snapshot_id, preservation_start_date, requirements)
select b.id, b.manufacturer_user_id, b.product_id, b.recipe_id, b.recipe_snapshot_id, b.production_date,
       coalesce(jsonb_strip_nulls(jsonb_build_object('processNotes', nullif(btrim(coalesce(s.snapshot ->> 'processNotes', '')), ''),
         'shelfLifeDays', s.snapshot -> 'shelfLifeDays', 'maturationDays', s.snapshot -> 'maturationDays')), '{}'::jsonb)
  from public.new_production_batches b left join public.new_recipe_snapshots s on s.id = b.recipe_snapshot_id
 where not exists (select 1 from public.new_batch_preservation p where p.batch_id = b.id);

-- ---------------------------------------------------------------------
-- 3. RPCs (the only write path)
-- ---------------------------------------------------------------------
create or replace function public.new_preservation_add_observation(
  p_batch_id uuid, p_observation text, p_observed_on date default current_date,
  p_temperature_c numeric default null, p_humidity_pct numeric default null, p_ph numeric default null, p_container_ok boolean default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); p public.new_batch_preservation%rowtype; b public.new_production_batches%rowtype; v_id uuid;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  select * into p from public.new_batch_preservation where batch_id = p_batch_id for update;
  if not found or p.manufacturer_user_id <> v_uid or not public.is_approved_manufacturer() then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if p.status <> 'PRESERVING' then raise exception 'This preservation record is already complete.' using errcode = 'P0001'; end if;
  select * into b from public.new_production_batches where id = p.batch_id;
  if b.status not in ('MATURING','QC_PENDING','NEEDS_REVIEW') then raise exception 'Batch is %; observations apply while it is maturing or awaiting QC.', b.status using errcode = 'P0001'; end if;
  if p_observed_on is null or p_observed_on > current_date then raise exception 'Observation date cannot be in the future.' using errcode = '22023'; end if;
  if p_observed_on < p.preservation_start_date then raise exception 'Observation date cannot precede the preservation start date.' using errcode = '22023'; end if;
  insert into public.new_batch_preservation_observations (batch_id, observed_on, observer_user_id, observation, temperature_c, humidity_pct, ph_value, container_ok)
  values (p.batch_id, p_observed_on, v_uid, left(btrim(coalesce(p_observation, '')), 1000), p_temperature_c, p_humidity_pct, p_ph, p_container_ok) returning id into v_id;
  insert into public.new_batch_preservation_audit (batch_id, event, actor_user_id, detail) values (p.batch_id, 'OBSERVATION', v_uid, jsonb_build_object('observationId', v_id));
  return v_id;
end; $$;

create or replace function public.new_preservation_complete(p_batch_id uuid, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); p public.new_batch_preservation%rowtype; b public.new_production_batches%rowtype; v_obs integer;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  select * into p from public.new_batch_preservation where batch_id = p_batch_id for update;
  if not found or p.manufacturer_user_id <> v_uid or not public.is_approved_manufacturer() then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if p.status <> 'PRESERVING' then raise exception 'This preservation record is already complete.' using errcode = 'P0001'; end if;
  select * into b from public.new_production_batches where id = p.batch_id for update;
  if b.status not in ('MATURING','QC_PENDING','NEEDS_REVIEW') then raise exception 'Batch is %; it cannot be completed in this state.', b.status using errcode = 'P0001'; end if;
  if current_date < b.eligible_date then raise exception 'Maturation is not complete until %.', b.eligible_date using errcode = 'P0001'; end if;
  select count(*) into v_obs from public.new_batch_preservation_observations where batch_id = p.batch_id;
  if v_obs < 1 then raise exception 'Record at least one inspection observation before completing maturation.' using errcode = 'P0001'; end if;
  update public.new_batch_preservation set status = 'MATURATION_COMPLETE', completed_on = current_date, completed_by = v_uid,
         completion_notes = nullif(left(btrim(coalesce(p_notes, '')), 500), '') where batch_id = p.batch_id;
  if b.status = 'MATURING' then update public.new_production_batches set status = 'QC_PENDING', updated_at = now() where id = b.id; end if;
  insert into public.new_batch_preservation_audit (batch_id, event, actor_user_id, detail) values (p.batch_id, 'COMPLETED', v_uid, jsonb_build_object('observations', v_obs));
  return jsonb_build_object('batchId', p.batch_id, 'status', 'MATURATION_COMPLETE', 'observations', v_obs, 'batchStatus', case when b.status = 'MATURING' then 'QC_PENDING' else b.status end);
end; $$;

-- ---------------------------------------------------------------------
-- 4. Finished-stock release gate
-- ---------------------------------------------------------------------
create or replace function public.new_fs_release_gate()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.new_batch_preservation%rowtype; v_obs integer;
begin
  select * into p from public.new_batch_preservation where batch_id = new.batch_id;
  if not found or p.status <> 'MATURATION_COMPLETE' then
    raise exception 'Finished stock cannot be released: the preservation/maturation record for this batch is not completed.' using errcode = 'P0001';
  end if;
  select count(*) into v_obs from public.new_batch_preservation_observations where batch_id = new.batch_id;
  if v_obs < 1 then raise exception 'Finished stock cannot be released: no inspection observation is recorded.' using errcode = 'P0001'; end if;
  return new;
end; $$;
revoke all on function public.new_fs_release_gate() from public, anon, authenticated;
drop trigger if exists new_fs_release_gate_trg on public.new_finished_batch_stock;
create trigger new_fs_release_gate_trg before insert on public.new_finished_batch_stock for each row execute function public.new_fs_release_gate();

-- ---------------------------------------------------------------------
-- 5. RLS and grants (read-only for clients; all writes go through the RPCs above)
-- ---------------------------------------------------------------------
alter table public.new_batch_preservation enable row level security;
alter table public.new_batch_preservation_observations enable row level security;
alter table public.new_batch_preservation_audit enable row level security;
revoke all on public.new_batch_preservation, public.new_batch_preservation_observations, public.new_batch_preservation_audit from public, anon, authenticated;
grant select on public.new_batch_preservation, public.new_batch_preservation_observations, public.new_batch_preservation_audit to authenticated;
grant all on public.new_batch_preservation, public.new_batch_preservation_observations, public.new_batch_preservation_audit to service_role;

drop policy if exists bp_read on public.new_batch_preservation;
create policy bp_read on public.new_batch_preservation for select to authenticated using (manufacturer_user_id = (select auth.uid()) or public.is_admin());
drop policy if exists bpo_read on public.new_batch_preservation_observations;
create policy bpo_read on public.new_batch_preservation_observations for select to authenticated
  using (exists (select 1 from public.new_batch_preservation p where p.batch_id = new_batch_preservation_observations.batch_id and (p.manufacturer_user_id = (select auth.uid()) or public.is_admin())));
drop policy if exists bpa_read on public.new_batch_preservation_audit;
create policy bpa_read on public.new_batch_preservation_audit for select to authenticated
  using (exists (select 1 from public.new_batch_preservation p where p.batch_id = new_batch_preservation_audit.batch_id and (p.manufacturer_user_id = (select auth.uid()) or public.is_admin())));

revoke all on function public.new_preservation_add_observation(uuid, text, date, numeric, numeric, numeric, boolean) from public, anon;
revoke all on function public.new_preservation_complete(uuid, text) from public, anon;
grant execute on function public.new_preservation_add_observation(uuid, text, date, numeric, numeric, numeric, boolean) to authenticated;
grant execute on function public.new_preservation_complete(uuid, text) to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'new_batch_preservation') then
    alter publication supabase_realtime add table public.new_batch_preservation;
  end if;
end $$;

-- ROLLBACK (manual):
--   drop trigger new_fs_release_gate_trg on public.new_finished_batch_stock; drop function public.new_fs_release_gate();
--   drop function public.new_preservation_complete(uuid, text); drop function public.new_preservation_add_observation(uuid, text, date, numeric, numeric, numeric, boolean);
--   drop trigger new_bp_create_trg on public.new_production_batches; drop function public.new_bp_create_for_batch();
--   drop table public.new_batch_preservation_audit, public.new_batch_preservation_observations, public.new_batch_preservation; drop function public.new_bp_guard();
--   drop trigger new_order_status_history_append_only on public.new_order_status_history; drop trigger new_order_status_history_no_truncate on public.new_order_status_history;
--   drop function public.new_append_only_guard();
