-- new_mapping_01: product -> manufacturer assignment: history, safe RPCs, no customer-facing side effects.
-- Additive. Does not delete or rewrite any existing row. Rollback block at the bottom.

-- 1. Append-only assignment history (written by a trigger so EVERY write path is recorded).
create table if not exists public.new_product_manufacturer_map_history (
  id bigint generated always as identity primary key,
  product_id text not null,
  action text not null check (action in ('ASSIGNED','REASSIGNED','REMOVED','NOTES_CHANGED')),
  from_manufacturer_id uuid,
  to_manufacturer_id uuid,
  notes text not null default '',
  reason text not null default '',
  changed_by uuid,
  changed_at timestamptz not null default now()
);
create index if not exists new_pmm_hist_product_idx on public.new_product_manufacturer_map_history(product_id, changed_at desc);
create index if not exists new_pmm_hist_to_idx on public.new_product_manufacturer_map_history(to_manufacturer_id);
create index if not exists new_pmm_hist_from_idx on public.new_product_manufacturer_map_history(from_manufacturer_id);

alter table public.new_product_manufacturer_map_history enable row level security;
revoke all on public.new_product_manufacturer_map_history from anon, authenticated;
grant select on public.new_product_manufacturer_map_history to authenticated;
grant all on public.new_product_manufacturer_map_history to service_role;

drop policy if exists pmm_hist_read on public.new_product_manufacturer_map_history;
create policy pmm_hist_read on public.new_product_manufacturer_map_history for select to authenticated
  using ((select public.is_admin())
         or to_manufacturer_id = (select auth.uid())
         or from_manufacturer_id = (select auth.uid()));

create or replace function public.new_pmm_history_immutable() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  raise exception 'Assignment history is append-only' using errcode = '42501';
end $$;
drop trigger if exists new_pmm_hist_immutable on public.new_product_manufacturer_map_history;
create trigger new_pmm_hist_immutable before update or delete on public.new_product_manufacturer_map_history
  for each row execute function public.new_pmm_history_immutable();

-- session variable lets the RPC attach a reason to the trigger-written row
create or replace function public.new_pmm_history_writer() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_reason text := coalesce(nullif(current_setting('new.pmm_reason', true), ''), '');
begin
  if tg_op = 'INSERT' then
    insert into public.new_product_manufacturer_map_history(product_id, action, to_manufacturer_id, notes, reason, changed_by)
    values (new.product_id, 'ASSIGNED', new.manufacturer_id, new.notes, v_reason, (select auth.uid()));
  elsif tg_op = 'UPDATE' then
    if new.manufacturer_id is distinct from old.manufacturer_id then
      insert into public.new_product_manufacturer_map_history(product_id, action, from_manufacturer_id, to_manufacturer_id, notes, reason, changed_by)
      values (new.product_id, 'REASSIGNED', old.manufacturer_id, new.manufacturer_id, new.notes, v_reason, (select auth.uid()));
    elsif new.notes is distinct from old.notes then
      insert into public.new_product_manufacturer_map_history(product_id, action, from_manufacturer_id, to_manufacturer_id, notes, reason, changed_by)
      values (new.product_id, 'NOTES_CHANGED', old.manufacturer_id, new.manufacturer_id, new.notes, v_reason, (select auth.uid()));
    end if;
  else
    insert into public.new_product_manufacturer_map_history(product_id, action, from_manufacturer_id, notes, reason, changed_by)
    values (old.product_id, 'REMOVED', old.manufacturer_id, old.notes, v_reason, (select auth.uid()));
  end if;
  return null;
end $$;
revoke execute on function public.new_pmm_history_writer() from public, anon, authenticated;
revoke execute on function public.new_pmm_history_immutable() from public, anon, authenticated;
drop trigger if exists new_pmm_history on public.new_product_manufacturer_map;
create trigger new_pmm_history after insert or update or delete on public.new_product_manufacturer_map
  for each row execute function public.new_pmm_history_writer();

-- 2. Remove the customer-facing side effect from the legacy function (signature + authorization unchanged;
--    used by the deployed new-customer-orders function). It no longer touches customer_products.
create or replace function public.new_admin_set_product_manufacturer(p_product_id text, p_manufacturer_id uuid, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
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
  return jsonb_build_object('ok', true, 'productId', p_product_id, 'manufacturerId', p_manufacturer_id);
end $$;

-- 3. Safety check shared by reassign / remove: what would be orphaned?
create or replace function public.new_pmm_blockers(p_product_id text, p_manufacturer_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
select jsonb_build_object(
  'openFulfillmentItems', (select count(*) from public.order_items oi
      join public.new_manufacturer_order_fulfillments f on f.id = oi.fulfillment_id
     where oi.product_id = p_product_id and f.manufacturer_id = p_manufacturer_id
       and f.fulfillment_status not in ('DELIVERED','CANCELLED','REJECTED','RETURNED','DELIVERY_FAILED')),
  'finishedJars', (select coalesce(sum(available_jars + reserved_jars), 0) from public.new_product_inventory
     where product_id = p_product_id and manufacturer_id = p_manufacturer_id),
  'activeBatches', (select count(*) from public.new_production_batches
     where product_id = p_product_id and manufacturer_user_id = p_manufacturer_id
       and status in ('IN_PRODUCTION','MATURING','QC_PENDING','NEEDS_REVIEW')));
$$;
revoke execute on function public.new_pmm_blockers(text, uuid) from public, anon, authenticated;

-- 4. Super-admin RPCs
create or replace function public.new_admin_assign_product(p_product_id text, p_manufacturer_id uuid, p_notes text default '', p_reason text default '')
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_cur uuid; v_b jsonb; v_active boolean;
begin
  if not public.is_super_admin() then raise exception 'Super admin only' using errcode = '42501'; end if;
  if p_manufacturer_id is null then raise exception 'Choose a manufacturer (use unassign to remove)' using errcode = '22023'; end if;
  select is_active into v_active from customer_products where id = p_product_id;
  if not found then raise exception 'Unknown product' using errcode = '22023'; end if;
  if not exists (select 1 from manufacturer_profiles where id = p_manufacturer_id and status = 'APPROVED') then
    raise exception 'Manufacturer is not approved (pending, rejected and suspended manufacturers cannot be assigned)' using errcode = '22023';
  end if;
  select manufacturer_id into v_cur from new_product_manufacturer_map where product_id = p_product_id for update;
  if v_cur is not null and v_cur <> p_manufacturer_id then
    if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'A reason is required to reassign a product' using errcode = '22023'; end if;
    v_b := new_pmm_blockers(p_product_id, v_cur);
    if (v_b ->> 'openFulfillmentItems')::int > 0 or (v_b ->> 'finishedJars')::numeric > 0 or (v_b ->> 'activeBatches')::int > 0 then
      raise exception 'Cannot reassign: current manufacturer still has open orders, finished stock or active batches for this product (%)', v_b::text using errcode = '55000';
    end if;
  end if;
  perform set_config('new.pmm_reason', coalesce(p_reason, ''), true);
  insert into new_product_manufacturer_map(product_id, manufacturer_id, notes, updated_by, updated_at)
  values (p_product_id, p_manufacturer_id, coalesce(p_notes, ''), auth.uid(), now())
  on conflict (product_id) do update set manufacturer_id = excluded.manufacturer_id, notes = excluded.notes,
    updated_by = excluded.updated_by, updated_at = now();
  perform set_config('new.pmm_reason', '', true);
  return jsonb_build_object('ok', true, 'productId', p_product_id, 'manufacturerId', p_manufacturer_id, 'previousManufacturerId', v_cur);
end $$;

create or replace function public.new_admin_unassign_product(p_product_id text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_cur uuid; v_b jsonb;
begin
  if not public.is_super_admin() then raise exception 'Super admin only' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'A reason is required to remove an assignment' using errcode = '22023'; end if;
  select manufacturer_id into v_cur from new_product_manufacturer_map where product_id = p_product_id for update;
  if v_cur is null then raise exception 'This product has no assignment' using errcode = 'P0002'; end if;
  v_b := new_pmm_blockers(p_product_id, v_cur);
  if (v_b ->> 'openFulfillmentItems')::int > 0 or (v_b ->> 'finishedJars')::numeric > 0 or (v_b ->> 'activeBatches')::int > 0 then
    raise exception 'Cannot remove: manufacturer still has open orders, finished stock or active batches for this product (%)', v_b::text using errcode = '55000';
  end if;
  perform set_config('new.pmm_reason', p_reason, true);
  delete from new_product_manufacturer_map where product_id = p_product_id;
  perform set_config('new.pmm_reason', '', true);
  return jsonb_build_object('ok', true, 'productId', p_product_id, 'removedManufacturerId', v_cur);
end $$;

create or replace function public.new_admin_mapping_overview()
returns table(product_id text, product_name text, category_id text, customer_facing_maker text, is_active boolean,
              manufacturer_id uuid, manufacturer_name text, manufacturer_status text, assigned_at timestamptz, notes text,
              template_status text, recipe_status text, finished_jars bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin only' using errcode = '42501'; end if;
  return query
  select p.id, p.name, p.category_id, p.maker, p.is_active,
         m.manufacturer_id, coalesce(nullif(mp.company_name, ''), nullif(mp.full_name, '')), mp.status::text, m.updated_at, m.notes,
         t.status::text,
         (select r.status::text from new_recipes r where r.product_id = p.id order by r.revision desc limit 1),
         coalesce((select sum(i.available_jars + i.reserved_jars) from new_product_inventory i where i.product_id = p.id), 0)::bigint
    from customer_products p
    left join new_product_manufacturer_map m on m.product_id = p.id
    left join manufacturer_profiles mp on mp.id = m.manufacturer_id
    left join new_recipe_templates t on t.product_id = p.id
   order by p.name;
end $$;

create or replace function public.new_admin_manufacturer_options()
returns table(manufacturer_id uuid, company_name text, city text, state text, assigned_products bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin only' using errcode = '42501'; end if;
  return query
  select mp.id, coalesce(nullif(mp.company_name, ''), nullif(mp.full_name, ''), 'Manufacturer'), coalesce(mp.city, ''), coalesce(mp.state, ''),
         (select count(*) from new_product_manufacturer_map m where m.manufacturer_id = mp.id)
    from manufacturer_profiles mp where mp.status = 'APPROVED' order by 2;
end $$;

create or replace function public.new_admin_mapping_history(p_product_id text default null, p_limit integer default 100)
returns table(id bigint, product_id text, product_name text, action text, from_manufacturer text, to_manufacturer text,
              notes text, reason text, changed_by uuid, changed_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super admin only' using errcode = '42501'; end if;
  return query
  select h.id, h.product_id, p.name, h.action,
         (select coalesce(nullif(x.company_name, ''), x.full_name) from manufacturer_profiles x where x.id = h.from_manufacturer_id),
         (select coalesce(nullif(x.company_name, ''), x.full_name) from manufacturer_profiles x where x.id = h.to_manufacturer_id),
         h.notes, h.reason, h.changed_by, h.changed_at
    from new_product_manufacturer_map_history h left join customer_products p on p.id = h.product_id
   where p_product_id is null or h.product_id = p_product_id
   order by h.changed_at desc, h.id desc limit greatest(1, least(coalesce(p_limit, 100), 500));
end $$;

-- Manufacturer view of their own assignments (read-only).
create or replace function public.new_my_assigned_products()
returns table(product_id text, product_name text, category_id text, assigned_at timestamptz, recipe_status text, template_status text)
language sql stable security definer set search_path = public as $$
select p.id, p.name, p.category_id, m.updated_at,
       (select r.status::text from new_recipes r where r.product_id = p.id and r.manufacturer_user_id = m.manufacturer_id order by r.revision desc limit 1),
       (select t.status::text from new_recipe_templates t where t.product_id = p.id)
  from new_product_manufacturer_map m join customer_products p on p.id = m.product_id
 where m.manufacturer_id = (select auth.uid()) and public.is_approved_manufacturer()
 order by p.name;
$$;

revoke execute on function public.new_admin_assign_product(text, uuid, text, text) from public, anon;
revoke execute on function public.new_admin_unassign_product(text, text) from public, anon;
revoke execute on function public.new_admin_mapping_overview() from public, anon;
revoke execute on function public.new_admin_manufacturer_options() from public, anon;
revoke execute on function public.new_admin_mapping_history(text, integer) from public, anon;
revoke execute on function public.new_my_assigned_products() from public, anon;
grant execute on function public.new_admin_assign_product(text, uuid, text, text) to authenticated;
grant execute on function public.new_admin_unassign_product(text, text) to authenticated;
grant execute on function public.new_admin_mapping_overview() to authenticated;
grant execute on function public.new_admin_manufacturer_options() to authenticated;
grant execute on function public.new_admin_mapping_history(text, integer) to authenticated;
grant execute on function public.new_my_assigned_products() to authenticated;

/* ---- ROLLBACK ----
drop function if exists public.new_my_assigned_products();
drop function if exists public.new_admin_mapping_history(text, integer);
drop function if exists public.new_admin_manufacturer_options();
drop function if exists public.new_admin_mapping_overview();
drop function if exists public.new_admin_unassign_product(text, text);
drop function if exists public.new_admin_assign_product(text, uuid, text, text);
drop function if exists public.new_pmm_blockers(text, uuid);
drop trigger if exists new_pmm_history on public.new_product_manufacturer_map;
-- (restore the legacy maker-overwrite behaviour ONLY if explicitly wanted: re-run new_customer_01_catalog.sql function body)
-- history table is kept (append-only audit data); drop only with explicit approval:
-- drop table public.new_product_manufacturer_map_history;
*/
