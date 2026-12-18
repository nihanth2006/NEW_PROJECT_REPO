-- =============================================================================
-- PicklePro Phase 1 · 01 · Auth core: roles, customer profiles, notifications
-- Additive and idempotent. Supabase-only. No data is deleted.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Role catalogue + user role assignments (single source of truth for roles)
-- -----------------------------------------------------------------------------
create table if not exists public.platform_roles (
  id text primary key,
  label text not null,
  is_admin boolean not null default false
);

insert into public.platform_roles (id, label, is_admin) values
  ('customer', 'Customer', false),
  ('manufacturer', 'Manufacturer', false),
  ('supplier', 'Supplier', false),
  ('verification_admin', 'Verification Admin', true),
  ('super_admin', 'Super Admin', true),
  ('shop_owner', 'Shop Owner', false)
on conflict (id) do nothing;

create table if not exists public.platform_user_roles (
  user_id uuid not null references auth.users (id) on delete cascade,
  role_id text not null references public.platform_roles (id),
  granted_by uuid references auth.users (id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null,
  primary key (user_id, role_id)
);

create index if not exists platform_user_roles_active_idx
  on public.platform_user_roles (user_id) where revoked_at is null;

alter table public.platform_roles enable row level security;
alter table public.platform_user_roles enable row level security;

-- -----------------------------------------------------------------------------
-- Role helper functions (SECURITY DEFINER so RLS policies can call them safely)
-- -----------------------------------------------------------------------------
create or replace function public.has_role(p_role text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.platform_user_roles r
    where r.user_id = (select auth.uid())
      and r.role_id = p_role
      and r.revoked_at is null
  );
$$;

create or replace function public.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_role('super_admin');
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.platform_user_roles r
    where r.user_id = (select auth.uid())
      and r.role_id in ('verification_admin', 'super_admin')
      and r.revoked_at is null
  );
$$;

-- Internal helper: grant / revoke roles (never exposed to API roles)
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
end;
$$;

create or replace function public.new_revoke_role(p_user_id uuid, p_role text, p_revoked_by uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.platform_user_roles
     set revoked_at = now(), revoked_by = p_revoked_by
   where user_id = p_user_id and role_id = p_role and revoked_at is null;
end;
$$;

-- Platform role catalogue is readable by signed-in users; assignments only by owner/admin.
drop policy if exists "new_platform_roles_read" on public.platform_roles;
create policy "new_platform_roles_read" on public.platform_roles
  for select to authenticated using (true);

drop policy if exists "new_user_roles_read_own_or_admin" on public.platform_user_roles;
create policy "new_user_roles_read_own_or_admin" on public.platform_user_roles
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

-- No INSERT/UPDATE/DELETE policies: role assignment only happens inside
-- SECURITY DEFINER functions and the service-role admin Edge Function.
revoke insert, update, delete, truncate on public.platform_user_roles from anon, authenticated;
revoke insert, update, delete, truncate on public.platform_roles from anon, authenticated;
revoke all on public.platform_user_roles from anon;

-- -----------------------------------------------------------------------------
-- Customer profiles (every account gets one; holds display identity)
-- -----------------------------------------------------------------------------
create table if not exists public.customer_profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '',
  email text not null default '',
  mobile text not null default '',
  gender text check (gender is null or gender in ('Male', 'Female')),
  avatar_url text,
  -- Display mirror only. Authorization NEVER reads this column; 'admin' is impossible.
  role text not null default 'customer'
    check (role in ('customer', 'manufacturer', 'supplier', 'verification_admin', 'super_admin', 'shop_owner')),
  taste_profile jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.customer_profiles enable row level security;

-- Clients may edit only their own display fields; identity/role columns are server-owned.
create or replace function public.new_guard_customer_profiles()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    new.updated_at := now();
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.id is distinct from (select auth.uid()) then
      raise exception 'You can only create your own profile' using errcode = '42501';
    end if;
    new.role := 'customer';
    new.created_at := now();
  else
    if new.role is distinct from old.role then
      raise exception 'Profile role is managed by PicklePro and cannot be changed' using errcode = '42501';
    end if;
    new.id := old.id;
    new.email := old.email;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists new_guard_customer_profiles on public.customer_profiles;
create trigger new_guard_customer_profiles
  before insert or update on public.customer_profiles
  for each row execute function public.new_guard_customer_profiles();

drop policy if exists "new_customer_profiles_select" on public.customer_profiles;
create policy "new_customer_profiles_select" on public.customer_profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());

drop policy if exists "new_customer_profiles_insert_own" on public.customer_profiles;
create policy "new_customer_profiles_insert_own" on public.customer_profiles
  for insert to authenticated
  with check (id = (select auth.uid()));

drop policy if exists "new_customer_profiles_update_own" on public.customer_profiles;
create policy "new_customer_profiles_update_own" on public.customer_profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

revoke delete, truncate on public.customer_profiles from anon, authenticated;
revoke all on public.customer_profiles from anon;

-- -----------------------------------------------------------------------------
-- New auth user -> customer profile + default customer role
-- (metadata may carry name/mobile/gender only; any role metadata is ignored)
-- -----------------------------------------------------------------------------
create or replace function public.new_handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_gender text := nullif(new.raw_user_meta_data ->> 'gender', '');
begin
  if v_gender is not null and v_gender not in ('Male', 'Female') then
    v_gender := null;
  end if;

  insert into public.customer_profiles (id, full_name, email, mobile, gender, role)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'full_name', ''), split_part(coalesce(new.email, ''), '@', 1)),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data ->> 'mobile', ''),
    v_gender,
    'customer'
  )
  on conflict (id) do nothing;

  perform public.new_grant_role(new.id, 'customer', null);
  return new;
end;
$$;

drop trigger if exists new_on_auth_user_created on auth.users;
create trigger new_on_auth_user_created
  after insert on auth.users
  for each row execute function public.new_handle_new_auth_user();

-- Keep profile email in sync when the auth email changes.
create or replace function public.new_sync_auth_user_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is distinct from old.email then
    update public.customer_profiles set email = coalesce(new.email, '') where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists new_on_auth_user_email_changed on auth.users;
create trigger new_on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public.new_sync_auth_user_email();

-- Whether an auth user has confirmed their email (used by verification records).
create or replace function public.new_auth_email_confirmed(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.users u where u.id = p_user_id and u.email_confirmed_at is not null);
$$;

-- -----------------------------------------------------------------------------
-- Notifications (written only by server functions; users read/ack their own)
-- -----------------------------------------------------------------------------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'customer',
  icon text not null default 'notifications-outline',
  title text not null,
  body text not null default '',
  time_label text not null default 'Just now',
  target_route text not null default '/',
  unread boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists notifications_user_created_idx
  on public.notifications (user_id, created_at desc);

alter table public.notifications enable row level security;

drop policy if exists "new_notifications_select_own" on public.notifications;
create policy "new_notifications_select_own" on public.notifications
  for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "new_notifications_update_own" on public.notifications;
create policy "new_notifications_update_own" on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

revoke all on public.notifications from anon;
revoke insert, update, delete, truncate on public.notifications from authenticated;
grant select on public.notifications to authenticated;
grant update (unread) on public.notifications to authenticated;

create or replace function public.new_notify_user(
  p_user_id uuid, p_role text, p_title text, p_body text, p_icon text, p_target_route text
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.notifications (user_id, role, icon, title, body, target_route)
  values (p_user_id, p_role, coalesce(p_icon, 'notifications-outline'), p_title, coalesce(p_body, ''), coalesce(p_target_route, '/'));
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications'
     ) then
    execute 'alter publication supabase_realtime add table public.notifications';
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- Function privileges: helpers callable by signed-in users only;
-- internal mutators never callable through the API.
-- -----------------------------------------------------------------------------
revoke execute on function public.has_role(text) from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_super_admin() from public, anon;
grant execute on function public.has_role(text) to authenticated;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_super_admin() to authenticated;

revoke execute on function public.new_grant_role(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.new_revoke_role(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.new_handle_new_auth_user() from public, anon, authenticated;
revoke execute on function public.new_sync_auth_user_email() from public, anon, authenticated;
revoke execute on function public.new_auth_email_confirmed(uuid) from public, anon, authenticated;
revoke execute on function public.new_notify_user(uuid, text, text, text, text, text) from public, anon, authenticated;
