-- new_security_01: stop new_mfg_manufacturer_info / new_mfg_supplier_info leaking
-- approval status + company/org name + city/state of ANY user id to every signed-in user.
--
-- Strategy (reversible, no data change):
--  1. Move the unrestricted lookups to *_i functions with no client EXECUTE grant.
--     SECURITY DEFINER callers run as the function owner, so they keep working.
--  2. Re-point every SECURITY DEFINER function that called the public lookup to *_i.
--  3. Keep the public names (RLS policies + Edge Functions use them) but only answer for:
--     the caller themself, an admin, or the service role (Edge Functions).
-- Rollback: new_security_01_rollback at the bottom of this file.

create or replace function public.new_mfg_manufacturer_info_i(p_user_id uuid)
returns table(approved boolean, company_name text, city text, state text)
language sql stable security definer set search_path = ''
as $$
select p.status = 'APPROVED',
  coalesce(nullif(p.company_name, ''), nullif(p.full_name, ''), 'Manufacturer Partner'),
  coalesce(p.city, ''), coalesce(p.state, '')
from public.manufacturer_profiles p where p.id = p_user_id;
$$;

create or replace function public.new_mfg_supplier_info_i(p_user_id uuid)
returns table(approved boolean, org_name text, city text, state text)
language sql stable security definer set search_path = ''
as $$
select p.verification_status = 'APPROVED',
  coalesce(nullif(p.org_name, ''), nullif(p.contact_person, ''), 'Verified Supplier'),
  coalesce(p.city, ''), coalesce(p.state, '')
from public.supplier_profiles p where p.id = p_user_id;
$$;

revoke execute on function public.new_mfg_manufacturer_info_i(uuid) from public, anon, authenticated;
revoke execute on function public.new_mfg_supplier_info_i(uuid) from public, anon, authenticated;

-- Re-point internal callers (definer functions only) to the *_i versions.
do $$
declare r record; d text;
begin
  for r in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f' and p.prosecdef
       and p.proname not in ('new_mfg_manufacturer_info','new_mfg_supplier_info',
                             'new_mfg_manufacturer_info_i','new_mfg_supplier_info_i')
       and (pg_get_functiondef(p.oid) like '%new_mfg_manufacturer_info(%'
         or pg_get_functiondef(p.oid) like '%new_mfg_supplier_info(%')
  loop
    d := pg_get_functiondef(r.oid);
    d := replace(d, 'new_mfg_manufacturer_info(', 'new_mfg_manufacturer_info_i(');
    d := replace(d, 'new_mfg_supplier_info(', 'new_mfg_supplier_info_i(');
    execute d;
  end loop;
end $$;

-- Public lookups: self / admin / service role only.
create or replace function public.new_mfg_manufacturer_info(p_user_id uuid)
returns table(approved boolean, company_name text, city text, state text)
language sql stable security definer set search_path = ''
as $$
select i.approved, i.company_name, i.city, i.state
  from public.new_mfg_manufacturer_info_i(p_user_id) i
 where p_user_id = (select auth.uid())
    or (select auth.role()) = 'service_role'
    or public.is_admin();
$$;

create or replace function public.new_mfg_supplier_info(p_user_id uuid)
returns table(approved boolean, org_name text, city text, state text)
language sql stable security definer set search_path = ''
as $$
select i.approved, i.org_name, i.city, i.state
  from public.new_mfg_supplier_info_i(p_user_id) i
 where p_user_id = (select auth.uid())
    or (select auth.role()) = 'service_role'
    or public.is_admin();
$$;

/* ---- ROLLBACK (reversible) ----
create or replace function public.new_mfg_manufacturer_info(p_user_id uuid)
returns table(approved boolean, company_name text, city text, state text)
language sql stable security definer set search_path = '' as $f$
select * from public.new_mfg_manufacturer_info_i(p_user_id) $f$;
create or replace function public.new_mfg_supplier_info(p_user_id uuid)
returns table(approved boolean, org_name text, city text, state text)
language sql stable security definer set search_path = '' as $f$
select * from public.new_mfg_supplier_info_i(p_user_id) $f$;
*/
