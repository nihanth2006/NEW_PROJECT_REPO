-- =============================================================================
-- SHADOW WRITE TESTS for the listing privacy policy. Whole script is rolled back.
-- Write rules are unchanged by new_supplier_02; these tests show they still hold after it.
-- Run: psql -v ON_ERROR_STOP=1 -f this_file   (on a local shadow database only)
-- =============================================================================
\set ON_ERROR_STOP 1
begin;

create or replace function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create or replace function pg_temp.expect_rows(p_name text, p_sql text, p_want int) returns void language plpgsql as $$
declare n int;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
  exception when others then
    n := -1;   -- denied by policy, privilege or a check constraint
  end;
  if n is distinct from p_want then
    raise exception 'WRITE FAIL: % (rows=%, want %)', p_name, n, p_want;
  end if;
  raise notice 'WRITE OK: % (rows=%)', p_name, n;
end $$;

-- Supplier B (6): cannot change or remove supplier A's listing; may manage its own.
select pg_temp.as_user('6');
select pg_temp.expect_rows('supplier B cannot update supplier A listing',
  $q$update public.new_supplier_ingredients set price_per_kg = 99 where ingredient_name = 'PRIV-A-active'$q$, 0);
select pg_temp.expect_rows('supplier B cannot delete supplier A listing',
  $q$delete from public.new_supplier_ingredients where ingredient_name = 'PRIV-A-active'$q$, 0);
select pg_temp.expect_rows('supplier B can update own listing',
  $q$update public.new_supplier_ingredients set price_per_kg = 6 where ingredient_name = 'PRIV-B-active'$q$, 1);
-- Insert naming supplier A's id is accepted, but the guard forces owner = auth.uid() (live new_mfg_01 guard).
-- Expected: the row is stored under B, never under A.
select pg_temp.expect_rows('supplier B insert naming supplier A is re-owned to B',
  $q$insert into public.new_supplier_ingredients (supplier_user_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg, is_active) values ('11111111-0000-4000-8000-000000000003', 'PRIV-spoof', 'Vegetables', 1, 1, 5, true)$q$, 1);
reset role;
do $$ begin
  if exists (select 1 from public.new_supplier_ingredients where ingredient_name = 'PRIV-spoof'
             and supplier_user_id = '11111111-0000-4000-8000-000000000003') then
    raise exception 'WRITE FAIL: spoofed row owned by supplier A';
  end if;
  if not exists (select 1 from public.new_supplier_ingredients where ingredient_name = 'PRIV-spoof'
             and supplier_user_id = '11111111-0000-4000-8000-000000000006') then
    raise exception 'WRITE FAIL: spoofed row not owned by supplier B';
  end if;
  raise notice 'WRITE OK: spoofed row is owned by supplier B, not A';
end $$;

-- Supplier A (3): full control of own listings, including the inactive one.
select pg_temp.as_user('3');
select pg_temp.expect_rows('supplier A can update own active listing',
  $q$update public.new_supplier_ingredients set price_per_kg = 7 where ingredient_name = 'PRIV-A-active'$q$, 1);
select pg_temp.expect_rows('supplier A can update own inactive listing',
  $q$update public.new_supplier_ingredients set price_per_kg = 7 where ingredient_name = 'PRIV-A-inactive'$q$, 1);

-- Approved manufacturer (2): read-only on supplier listings.
select pg_temp.as_user('2');
select pg_temp.expect_rows('manufacturer cannot update a supplier listing',
  $q$update public.new_supplier_ingredients set price_per_kg = 1 where ingredient_name = 'PRIV-A-active'$q$, 0);

-- Verification admin (4) and super admin (7): oversight read; writes unchanged from before (WITH CHECK requires own id).
select pg_temp.as_user('7');
select pg_temp.expect_rows('super admin cannot rewrite another supplier listing (check rule unchanged)',
  $q$update public.new_supplier_ingredients set price_per_kg = 1 where ingredient_name = 'PRIV-A-active'$q$, -1);

-- Pending supplier (8): no listing rights at all.
select pg_temp.as_user('8');
select pg_temp.expect_rows('pending supplier cannot insert a listing',
  $q$insert into public.new_supplier_ingredients (supplier_user_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg, is_active) values ('11111111-0000-4000-8000-000000000008', 'PRIV-pending', 'Vegetables', 1, 1, 5, true)$q$, -1);

rollback;
