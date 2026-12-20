-- =============================================================================
-- PicklePro Phase 1 · 05 · Explicit Data API grants + hardening
-- New Supabase projects do not auto-grant table privileges to API roles, so
-- each table gets exactly the privileges its RLS policies are designed for.
-- RLS policies and guard triggers still decide WHICH rows/columns may change.
-- Found by supabase/tests/new_phase1_rls_tests.sql (first run). Idempotent.
-- =============================================================================

-- Role catalogue / assignments: read-only to signed-in users (RLS: own or admin)
grant select on public.platform_roles to authenticated;
grant select on public.platform_user_roles to authenticated;

-- Customer profiles: own row read / create / edit (guard trigger blocks role changes)
grant select, insert, update on public.customer_profiles to authenticated;

-- Manufacturer verification
grant select, insert, update on public.manufacturer_profiles to authenticated;
grant select, insert, update on public.manufacturer_bank_details to authenticated;
grant select, insert on public.manufacturer_documents to authenticated;
grant select on public.manufacturer_audit_logs to authenticated;

-- Supplier verification (profiles are created only by register_supplier_onboarding)
grant select, update on public.supplier_profiles to authenticated;
grant select, insert on public.supplier_documents to authenticated;
grant select on public.supplier_audit_logs to authenticated;

-- Notifications: read own, toggle `unread` only (granted in 01, repeated for clarity)
grant select on public.notifications to authenticated;
grant update (unread) on public.notifications to authenticated;

-- Server-side (Edge Functions with the service role key; never shipped to clients)
grant select, insert, update, delete on
  public.platform_roles, public.platform_user_roles, public.customer_profiles,
  public.manufacturer_profiles, public.manufacturer_bank_details, public.manufacturer_documents,
  public.manufacturer_audit_logs, public.supplier_profiles, public.supplier_documents,
  public.supplier_audit_logs, public.notifications
to service_role;

-- -----------------------------------------------------------------------------
-- Hardening: "is this application editable?" answers only for the caller
-- (or an administrator), so it cannot be used to probe other accounts.
-- -----------------------------------------------------------------------------
create or replace function public.manufacturer_application_editable(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (p_user_id = (select auth.uid()) or public.is_admin()
          or (select auth.uid()) is null and current_user not in ('authenticated', 'anon'))
     and exists (
       select 1 from public.manufacturer_profiles p
       where p.id = p_user_id and p.status in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED')
     );
$$;

create or replace function public.supplier_application_editable(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (p_user_id = (select auth.uid()) or public.is_admin()
          or (select auth.uid()) is null and current_user not in ('authenticated', 'anon'))
     and exists (
       select 1 from public.supplier_profiles p
       where p.id = p_user_id and p.verification_status in ('DRAFT', 'REJECTED', 'RESUBMISSION_REQUIRED')
     );
$$;

-- -----------------------------------------------------------------------------
-- Keep the display-only customer_profiles.role mirror in step with the
-- server-owned role assignments (authorization never reads the mirror).
-- -----------------------------------------------------------------------------
create or replace function public.new_grant_role(p_user_id uuid, p_role text, p_granted_by uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.platform_user_roles (user_id, role_id, granted_by)
  values (p_user_id, p_role, p_granted_by)
  on conflict (user_id, role_id) do update
    set revoked_at = null,
        revoked_by = null,
        granted_at = case when public.platform_user_roles.revoked_at is null
                          then public.platform_user_roles.granted_at else now() end,
        granted_by = coalesce(excluded.granted_by, public.platform_user_roles.granted_by);

  if p_role <> 'customer' then
    update public.customer_profiles set role = p_role
     where id = p_user_id and role is distinct from p_role
       and not (role = 'super_admin' and p_role = 'verification_admin');
  end if;
end;
$$;

revoke execute on function public.new_grant_role(uuid, text, uuid) from public, anon, authenticated;
