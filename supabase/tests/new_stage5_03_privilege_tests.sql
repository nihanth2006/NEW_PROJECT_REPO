-- PicklePro Stage 5 — client roles must not hold TRUNCATE/REFERENCES/TRIGGER on any public table, and normal access still works.
-- Run AFTER new_stage5_03_revoke_dangerous_table_privileges.sql. Rolled back.
begin;
create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to anon, authenticated; grant all on t_results_seq_seq to anon, authenticated;
do $$
declare n int; s text; t text;
begin
  select count(*) into n from information_schema.role_table_grants
   where table_schema='public' and grantee in ('anon','authenticated') and privilege_type in ('TRUNCATE','REFERENCES','TRIGGER');
  insert into t_results(name, ok, detail) values ('no TRUNCATE/REFERENCES/TRIGGER grants to anon/authenticated on public tables', n = 0, n::text);
  foreach t in array array['customer_orders','customer_wishlist','new_product_manufacturer_map','categories'] loop
    perform set_config('request.jwt.claims','{"role":"authenticated","sub":"11111111-0000-4000-8000-000000000005"}',true); execute 'set local role authenticated';
    begin execute format('truncate table public.%I', t); s := 'allowed'; exception when others then s := sqlstate; end;
    execute 'reset role'; insert into t_results(name, ok, detail) values ('authenticated cannot TRUNCATE '||t, s = '42501', s);
    perform set_config('request.jwt.claims','{"role":"anon"}',true); execute 'set local role anon';
    begin execute format('truncate table public.%I', t); s := 'allowed'; exception when others then s := sqlstate; end;
    execute 'reset role'; insert into t_results(name, ok, detail) values ('anon cannot TRUNCATE '||t, s = '42501', s);
  end loop;
  perform set_config('request.jwt.claims','{"role":"anon"}',true); execute 'set local role anon';
  begin perform count(*) from public.customer_products; s := 'ok'; exception when others then s := sqlstate; end;
  execute 'reset role'; insert into t_results(name, ok, detail) values ('anon can still read the public catalog', s = 'ok', s);
  perform set_config('request.jwt.claims','{"role":"authenticated","sub":"11111111-0000-4000-8000-000000000001"}',true); execute 'set local role authenticated';
  begin insert into public.customer_wishlist(user_id, product_id) select '11111111-0000-4000-8000-000000000001', id from customer_products order by id limit 1 on conflict do nothing; s := 'ok'; exception when others then s := sqlstate; end;
  execute 'reset role'; insert into t_results(name, ok, detail) values ('customer can still write own wishlist', s = 'ok', s);
end $$;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t_results;
select name, detail from t_results where not ok;
rollback;
