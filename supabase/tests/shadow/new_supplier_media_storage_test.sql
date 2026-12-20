-- SHADOW TEST: supabase/new_supplier_03_marketplace_media_bucket.sql (run on a shadow database only).
-- Whole script is one transaction and is rolled back. Storage schema here is a minimal stand-in
-- (buckets, objects, foldername) so the policy logic can be exercised without the full Storage service.
\set ON_ERROR_STOP 1
begin;

create or replace function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function pg_temp.expect_count(p_name text, p_sql text, p_want int) returns void language plpgsql as $$
declare n int;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
  exception when others then
    n := -1;
  end;
  if n is distinct from p_want then
    raise exception 'MEDIA FAIL: % (rows=%, want %)', p_name, n, p_want;
  end if;
  raise notice 'MEDIA OK: % (rows=%)', p_name, n;
end $$;

-- Approved supplier A (3) uploads to own product-photos folder: allowed.
select pg_temp.as_user('11111111-0000-4000-8000-000000000003');
select pg_temp.expect_count('approved supplier writes own product photo',
  $q$insert into storage.objects (bucket_id, name) values ('fpo-marketplace-media', '11111111-0000-4000-8000-000000000003/product-photos/a.jpg')$q$, 1);

-- Supplier A cannot write into supplier B's folder.
select pg_temp.expect_count('supplier cannot write into another supplier folder',
  $q$insert into storage.objects (bucket_id, name) values ('fpo-marketplace-media', '11111111-0000-4000-8000-000000000006/product-photos/x.jpg')$q$, -1);

-- Supplier A cannot write into a folder other than product-photos.
select pg_temp.expect_count('supplier cannot write outside product-photos',
  $q$insert into storage.objects (bucket_id, name) values ('fpo-marketplace-media', '11111111-0000-4000-8000-000000000003/quality-certificates/c.pdf')$q$, -1);

-- Pending supplier (8, verification not approved) cannot write.
select pg_temp.as_user('11111111-0000-4000-8000-000000000008');
select pg_temp.expect_count('pending supplier cannot write',
  $q$insert into storage.objects (bucket_id, name) values ('fpo-marketplace-media', '11111111-0000-4000-8000-000000000008/product-photos/p.jpg')$q$, -1);

-- Customer (1) cannot write.
select pg_temp.as_user('11111111-0000-4000-8000-000000000001');
select pg_temp.expect_count('customer cannot write',
  $q$insert into storage.objects (bucket_id, name) values ('fpo-marketplace-media', '11111111-0000-4000-8000-000000000001/product-photos/c.jpg')$q$, -1);

-- Any authenticated user can read the marketplace bucket (public product photos).
select pg_temp.as_user('11111111-0000-4000-8000-000000000002');
select pg_temp.expect_count('manufacturer reads marketplace photo',
  $q$select 1 from storage.objects where bucket_id = 'fpo-marketplace-media' and name = '11111111-0000-4000-8000-000000000003/product-photos/a.jpg'$q$, 1);

-- Supplier B cannot delete supplier A's photo; admin (4) can moderate it.
select pg_temp.as_user('11111111-0000-4000-8000-000000000006');
select pg_temp.expect_count('other supplier cannot delete photo',
  $q$delete from storage.objects where bucket_id = 'fpo-marketplace-media' and name = '11111111-0000-4000-8000-000000000003/product-photos/a.jpg'$q$, 0);
select pg_temp.as_user('11111111-0000-4000-8000-000000000004');
select pg_temp.expect_count('admin can moderate photo',
  $q$delete from storage.objects where bucket_id = 'fpo-marketplace-media' and name = '11111111-0000-4000-8000-000000000003/product-photos/a.jpg'$q$, 1);

-- Bucket configuration matches the app (public read, JPEG/PNG/WEBP, 10 MB).
reset role;
do $$
begin
  if not exists (select 1 from storage.buckets where id = 'fpo-marketplace-media' and public
                 and file_size_limit = 10485760
                 and allowed_mime_types @> array['image/jpeg','image/png','image/webp']) then
    raise exception 'MEDIA FAIL: bucket configuration';
  end if;
  raise notice 'MEDIA OK: bucket configuration';
end $$;

rollback;
