-- =============================================================================
-- PicklePro Phase 1 · reset the p1test.* fixture accounts before a test run.
-- Touches ONLY the fixture user ids below (never real users). Run as the
-- database owner. Documents/audit rows cascade from the deleted profiles.
-- =============================================================================
begin;

set local storage.allow_delete_query = 'true';

delete from storage.objects
where bucket_id in ('manufacturer-documents', 'supplier-documents', 'customer-uploads')
  and split_part(name, '/', 1) in (
    '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002',
    '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000005',
    '11111111-0000-4000-8000-000000000006');

delete from public.supplier_profiles where id in (
  '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000006',
  '11111111-0000-4000-8000-000000000005', '11111111-0000-4000-8000-000000000001');
delete from public.manufacturer_profiles where id in (
  '11111111-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000005',
  '11111111-0000-4000-8000-000000000001');

delete from public.notifications where user_id in (
  '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002',
  '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000004',
  '11111111-0000-4000-8000-000000000005', '11111111-0000-4000-8000-000000000006');

-- Non-admin fixtures: back to a single active customer role.
delete from public.platform_user_roles where user_id in (
  '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002',
  '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000005',
  '11111111-0000-4000-8000-000000000006');
insert into public.platform_user_roles (user_id, role_id)
select u, 'customer' from unnest(array[
  '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002',
  '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000005',
  '11111111-0000-4000-8000-000000000006']::uuid[]) as u;
update public.customer_profiles set role = 'customer' where id in (
  '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002',
  '11111111-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000005',
  '11111111-0000-4000-8000-000000000006');

-- Verification admin fixture keeps exactly one active verification_admin role.
delete from public.platform_user_roles where user_id = '11111111-0000-4000-8000-000000000004';
insert into public.platform_user_roles (user_id, role_id)
values ('11111111-0000-4000-8000-000000000004', 'verification_admin');
update public.customer_profiles set role = 'verification_admin'
where id = '11111111-0000-4000-8000-000000000004';

commit;
