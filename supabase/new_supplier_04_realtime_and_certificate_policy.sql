-- PicklePro supplier module, additive changes approved by the owner.
-- A. Realtime: publish the three operational tables used by supplier and manufacturer screens.
--    Realtime postgres_changes delivers a row only if the subscriber passes that table's RLS SELECT policy:
--      new_open_requests          : owner manufacturer / admin / approved supplier (open requests)
--      new_manufacturer_requirements: manufacturer, assigned supplier, admin
--      new_shipments              : supplier, manufacturer, admin
-- B. Storage: approved suppliers may upload their own quality certificates to the private
--    supplier-documents bucket. This is a NEW permissive insert policy. The existing
--    new_supplier_docs_storage_insert policy (editable applications) is not changed.
--    Read stays owner/admin only (existing new_supplier_docs_storage_select); access to files is via signed URLs.
--
-- Idempotent: safe to re-run. No data is changed and no table or bucket is dropped.
--
-- APPLIED LIVE to evinazsokefuaxxgrmob (owner approval, section 7 A+B). Verified after apply:
--   supabase_realtime now has 23 tables incl. the three above; storage.objects policies 21 -> 22.
--   supabase/tests/new_supplier_certificate_storage_test.mjs     9/9 pass (approved upload, signed URL only,
--     other supplier / manufacturer / anon cannot read, cross-folder and customer uploads refused).
--   supabase/tests/new_supplier_open_request_realtime_test.mjs   pass (approved supplier receives INSERT;
--     draft supplier and customer do not). Test requests are cancelled, not deleted (no DELETE grant).

begin;

do $$
declare
  t text;
begin
  foreach t in array array['new_open_requests', 'new_manufacturer_requirements', 'new_shipments'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

drop policy if exists new_supplier_cert_storage_insert on storage.objects;
create policy new_supplier_cert_storage_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'supplier-documents'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] = 'quality-certificates'
    and (select public.is_approved_supplier())
  );

commit;
