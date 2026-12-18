-- =============================================================================
-- PicklePro Phase 1 · 04 · Private storage buckets, storage RLS, auth context,
-- and the owner-only Super Admin bootstrap. Additive and idempotent.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Buckets (private; MIME allowlist; 10 MB cap; avatars limited to images)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('manufacturer-documents', 'manufacturer-documents', false, 10485760,
     array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  ('supplier-documents', 'supplier-documents', false, 10485760,
     array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  ('customer-uploads', 'customer-uploads', false, 10485760,
     array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Paths are always "<auth.uid()>/<folder>/<timestamp>-<file>".
-- Verification documents: owner may upload only while the application is editable;
-- owner and administrators may read; nobody may overwrite or delete via the API.
drop policy if exists "new_mfg_docs_storage_insert" on storage.objects;
create policy "new_mfg_docs_storage_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'manufacturer-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.manufacturer_application_editable((select auth.uid()))
  );

drop policy if exists "new_mfg_docs_storage_select" on storage.objects;
create policy "new_mfg_docs_storage_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'manufacturer-documents'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin())
  );

drop policy if exists "new_supplier_docs_storage_insert" on storage.objects;
create policy "new_supplier_docs_storage_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'supplier-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.supplier_application_editable((select auth.uid()))
  );

drop policy if exists "new_supplier_docs_storage_select" on storage.objects;
create policy "new_supplier_docs_storage_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'supplier-documents'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin())
  );

-- Customer uploads (profile avatars in Phase 1): owner folder only.
drop policy if exists "new_customer_uploads_storage_insert" on storage.objects;
create policy "new_customer_uploads_storage_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'customer-uploads'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists "new_customer_uploads_storage_select" on storage.objects;
create policy "new_customer_uploads_storage_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'customer-uploads'
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin())
  );

-- -----------------------------------------------------------------------------
-- RPC: the signed-in user's server-verified authorization context
-- -----------------------------------------------------------------------------
create or replace function public.get_my_auth_context()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', (select auth.uid()),
    'roles', coalesce((
      select jsonb_agg(r.role_id order by r.role_id)
      from public.platform_user_roles r
      where r.user_id = (select auth.uid()) and r.revoked_at is null
    ), '[]'::jsonb),
    'is_super_admin', public.is_super_admin(),
    'is_verification_admin', public.is_admin(),
    'manufacturer_status', (select p.status from public.manufacturer_profiles p where p.id = (select auth.uid())),
    'supplier_status', (select s.verification_status from public.supplier_profiles s where s.id = (select auth.uid())),
    'email_confirmed', public.new_auth_email_confirmed((select auth.uid()))
  )
  where (select auth.uid()) is not null;
$$;

revoke execute on function public.get_my_auth_context() from public, anon;
grant execute on function public.get_my_auth_context() to authenticated;

-- -----------------------------------------------------------------------------
-- Owner-only bootstrap for the first Super Admin (run in the SQL editor).
-- Not callable through the API by any client role.
--   select public.new_bootstrap_super_admin('owner@example.com');
-- -----------------------------------------------------------------------------
create or replace function public.new_bootstrap_super_admin(p_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid;
begin
  select id into v_uid from auth.users where lower(email) = lower(trim(p_email));
  if v_uid is null then
    raise exception 'No auth user with email %', p_email;
  end if;
  perform public.new_grant_role(v_uid, 'super_admin', null);
  perform public.new_grant_role(v_uid, 'verification_admin', null);
  perform public.new_revoke_role(v_uid, 'customer', null);
  return v_uid;
end;
$$;

revoke execute on function public.new_bootstrap_super_admin(text) from public, anon, authenticated;
