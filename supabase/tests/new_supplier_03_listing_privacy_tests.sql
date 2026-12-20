-- Listing-privacy policy before/after comparison on new_supplier_ingredients (rolled back).
-- Evidence matrix: for each role, how many of 3 seeded rows it can read (A active, A inactive, B active) under the OLD and NEW policy.
begin;
create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated, anon; grant all on t_results_seq_seq to authenticated, anon;
create temp table t_m (phase text, who text, visible int, writes_ok boolean) on commit drop;
grant all on t_m to authenticated, anon;
create function pg_temp.t_as(p text) returns void language plpgsql as $$ begin execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub','11111111-0000-4000-8000-00000000000'||p,'role','authenticated')::text, true);
  execute 'set local role authenticated'; end $$;
create function pg_temp.t_service() returns void language plpgsql as $$ begin execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('role','service_role')::text, true); end $$;
create function pg_temp.t_anon() returns void language plpgsql as $$ begin execute 'reset role';
  perform set_config('request.jwt.claims', '{}', true); execute 'set local role anon'; end $$;
create function pg_temp.t_ok(n text, o boolean, d text default '') returns void language sql as $$ insert into t_results(name,ok,detail) values(n,coalesce(o,false),coalesce(d,'')); $$;

do $$ declare g3 uuid; g6 uuid; begin
  perform pg_temp.t_service();
  insert into supplier_profiles (id, org_name, contact_person, email, mobile, verification_status)
  values ('11111111-0000-4000-8000-000000000006','Other FPO','Other','u6@x.test','9000000006','APPROVED')
  on conflict (id) do update set verification_status='APPROVED';
  -- role row so is_approved_supplier() holds for user 6
  insert into platform_user_roles (user_id, role_id) values ('11111111-0000-4000-8000-000000000006','supplier') on conflict do nothing;
  perform pg_temp.t_as('3');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code) values (auth.uid(),'PrivA','y','Guntur','AP','522001') returning id into g3;
  insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg, is_active) values
    (auth.uid(), g3, 'PRIV-A-active','Vegetables',10,10,5,true), (auth.uid(), g3, 'PRIV-A-inactive','Vegetables',10,10,5,false);
  perform pg_temp.t_as('6');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code) values (auth.uid(),'PrivB','y','Guntur','AP','522001') returning id into g6;
  insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg, is_active) values
    (auth.uid(), g6, 'PRIV-B-active','Vegetables',10,10,5,true);
  perform pg_temp.t_ok('fixture: supplier 6 is an approved supplier (has role + approved profile)', (select is_approved_supplier()));
end $$;

create function pg_temp.snap(p_phase text) returns void language plpgsql as $$
declare r text; n int;
begin
  foreach r in array array['anon','1','2','3','4','5','6','7'] loop
    if r='anon' then perform pg_temp.t_anon(); else perform pg_temp.t_as(r); end if;
    begin select count(*) into n from new_supplier_ingredients where ingredient_name like 'PRIV-%';
    exception when others then n := -1; end;
    insert into t_m values (p_phase, r, n, null);
  end loop;
  perform pg_temp.t_service();
end $$;
grant execute on function pg_temp.snap(text) to public;

-- OLD policy (as live today)
select pg_temp.t_service();
drop policy ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));
select pg_temp.snap('before');

-- NEW policy (migration section 10)
select pg_temp.t_service();
drop policy ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and (select public.is_approved_manufacturer()));
select pg_temp.snap('after');

do $$ declare v int; begin
  perform pg_temp.t_service();
  select visible into v from t_m where phase='before' and who='6'; perform pg_temp.t_ok('BEFORE: supplier B could read supplier A active listing (leak, sees 2: own + A active)', v=2, v::text);
  select visible into v from t_m where phase='after' and who='6';  perform pg_temp.t_ok('AFTER: supplier B reads only own listing (1)', v=1, v::text);
  select visible into v from t_m where phase='after' and who='3';  perform pg_temp.t_ok('AFTER: supplier A reads own active + inactive (2) and not B', v=2, v::text);
  select visible into v from t_m where phase='before' and who='3'; perform pg_temp.t_ok('BEFORE: supplier A saw 3 (own 2 + B active)', v=3, v::text);
  select visible into v from t_m where phase='after' and who='2';  perform pg_temp.t_ok('AFTER: approved manufacturer discovers all ACTIVE listings (2), not inactive', v=2, v::text);
  select visible into v from t_m where phase='before' and who='2'; perform pg_temp.t_ok('BEFORE==AFTER for manufacturer', v=2, v::text);
  select visible into v from t_m where phase='after' and who='1';  perform pg_temp.t_ok('AFTER: customer sees 0', v=0, v::text);
  select visible into v from t_m where phase='after' and who='5';  perform pg_temp.t_ok('AFTER: unapproved/attacker sees 0', v=0, v::text);
  select visible into v from t_m where phase='after' and who='anon'; perform pg_temp.t_ok('AFTER: anon blocked (no privilege or 0 rows)', v in (0,-1), v::text);
  select visible into v from t_m where phase='before' and who='anon'; perform pg_temp.t_ok('BEFORE: anon also blocked', v in (0,-1), v::text);
  select visible into v from t_m where phase='after' and who='4';  perform pg_temp.t_ok('AFTER: verification admin keeps admin oversight (3)', v=3, v::text);
  select visible into v from t_m where phase='after' and who='7';  perform pg_temp.t_ok('AFTER: super admin keeps oversight (3)', v=3, v::text);
end $$;

-- writes: supplier B cannot modify A rows; owner can modify own
do $$ declare n int; begin
  perform pg_temp.t_as('6'); update new_supplier_ingredients set price_per_kg = 99 where ingredient_name='PRIV-A-active'; get diagnostics n = row_count;
  perform pg_temp.t_ok('supplier B cannot update supplier A listing', n=0, n::text);
  delete from new_supplier_ingredients where ingredient_name='PRIV-A-active'; get diagnostics n = row_count;
  perform pg_temp.t_ok('supplier B cannot delete supplier A listing', n=0, n::text);
  perform pg_temp.t_as('3'); update new_supplier_ingredients set price_per_kg = 6 where ingredient_name='PRIV-A-active'; get diagnostics n = row_count;
  perform pg_temp.t_ok('supplier A can still update own listing', n=1, n::text);
  perform pg_temp.t_as('2'); update new_supplier_ingredients set price_per_kg = 1 where ingredient_name='PRIV-A-active'; get diagnostics n = row_count;
  perform pg_temp.t_ok('manufacturer cannot update supplier listing', n=0, n::text);
  perform pg_temp.t_service();
end $$;

select 'MATRIX' as k, who, max(visible) filter (where phase='before') as before_rows, max(visible) filter (where phase='after') as after_rows from t_m group by who order by who;
select seq, case when ok then 'PASS' else 'FAIL' end result, name, detail from t_results order by seq;
rollback;
