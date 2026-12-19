-- PicklePro product -> manufacturer mapping tests (rolled back). Requires new_customer_01 + new_mapping_01.
-- Users: 0001 customer, 0002 approved manufacturer, 0003 supplier, 0004 verification admin, 0005 attacker, 0007 super admin.
begin;
create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated; grant all on t_results_seq_seq to authenticated;
create function pg_temp.t_as(p_user text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.t_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true); end $$;
create function pg_temp.t_ok(p_name text, p_ok boolean, p_detail text default '') returns void language sql as $$
  insert into t_results (name, ok, detail) values (p_name, coalesce(p_ok, false), coalesce(p_detail, ''));
$$;

do $$
declare n int; r jsonb; v_maker_before text; v_maker_after text; v_hash_before text; v_hash_after text;
  m2 uuid := '11111111-0000-4000-8000-000000000002'; m4 uuid := '11111111-0000-4000-8000-000000000004';
begin
  perform pg_temp.t_service();
  perform pg_temp.t_ok('precondition: no mappings', (select count(*) = 0 from new_product_manufacturer_map));
  -- second approved manufacturer (profile row only) and a pending one
  insert into manufacturer_profiles (id, company_name, status) values (m4, 'Second Test Mfg', 'APPROVED');
  select maker into v_maker_before from customer_products where id = 'prod-avakaya';
  select md5(string_agg(c::text, '' order by id)) into v_hash_before from customer_products c where id <> 'prod-avakaya';

  -- authorization
  foreach n in array array[1, 2, 3, 4, 5] loop
    perform pg_temp.t_as(n::text);
    begin perform new_admin_assign_product('prod-avakaya', m2, '', ''); perform pg_temp.t_ok('assign denied for user ' || n, false, 'allowed');
    exception when others then perform pg_temp.t_ok('assign denied for user ' || n, sqlerrm like 'Super admin only%', sqlerrm); end;
    begin perform * from new_admin_mapping_overview(); perform pg_temp.t_ok('overview denied for user ' || n, false, 'allowed');
    exception when others then perform pg_temp.t_ok('overview denied for user ' || n, sqlerrm like 'Super admin only%', sqlerrm); end;
    reset role;
  end loop;

  perform pg_temp.t_as('7');
  r := new_admin_assign_product('prod-avakaya', m2, 'first assignment', '');
  perform pg_temp.t_ok('super admin assigns product', (r ->> 'ok')::boolean and (select manufacturer_id = m2 from new_product_manufacturer_map where product_id = 'prod-avakaya'));
  select maker into v_maker_after from customer_products where id = 'prod-avakaya';
  perform pg_temp.t_ok('customer-facing maker is NOT overwritten', v_maker_after is not distinct from v_maker_before, coalesce(v_maker_after, 'null'));
  perform pg_temp.t_ok('other products untouched', (select md5(string_agg(c::text, '' order by id)) from customer_products c where id <> 'prod-avakaya') = v_hash_before);
  perform pg_temp.t_ok('history row ASSIGNED written with actor', exists (select 1 from new_product_manufacturer_map_history where product_id = 'prod-avakaya' and action = 'ASSIGNED' and to_manufacturer_id = m2 and changed_by = '11111111-0000-4000-8000-000000000007'));

  begin perform new_admin_assign_product('prod-nope', m2); perform pg_temp.t_ok('unknown product rejected', false);
  exception when others then perform pg_temp.t_ok('unknown product rejected', sqlerrm like 'Unknown product%', sqlerrm); end;
  begin perform new_admin_assign_product('prod-magaya', gen_random_uuid()); perform pg_temp.t_ok('non-existent manufacturer rejected', false);
  exception when others then perform pg_temp.t_ok('non-existent manufacturer rejected', sqlerrm like '%not approved%', sqlerrm); end;
  perform pg_temp.t_service();
  update manufacturer_profiles set status = 'SUSPENDED' where id = m4;
  perform pg_temp.t_as('7');
  begin perform new_admin_assign_product('prod-magaya', m4); perform pg_temp.t_ok('suspended manufacturer rejected', false);
  exception when others then perform pg_temp.t_ok('suspended manufacturer rejected', sqlerrm like '%not approved%', sqlerrm); end;
  foreach n in array array[0] loop null; end loop;
  perform pg_temp.t_service();
  update manufacturer_profiles set status = 'PENDING' where id = m4;
  perform pg_temp.t_as('7');
  begin perform new_admin_assign_product('prod-magaya', m4); perform pg_temp.t_ok('pending manufacturer rejected', false);
  exception when others then perform pg_temp.t_ok('pending manufacturer rejected', sqlerrm like '%not approved%', sqlerrm); end;
  perform pg_temp.t_ok('rejected attempts left no mapping', not exists (select 1 from new_product_manufacturer_map where product_id = 'prod-magaya'));

  -- reassignment rules
  perform pg_temp.t_service();
  update manufacturer_profiles set status = 'APPROVED' where id = m4;
  perform pg_temp.t_as('7');
  begin perform new_admin_assign_product('prod-avakaya', m4, '', ''); perform pg_temp.t_ok('reassign needs a reason', false);
  exception when others then perform pg_temp.t_ok('reassign needs a reason', sqlerrm like 'A reason is required%', sqlerrm); end;
  perform pg_temp.t_service();
  insert into new_product_inventory (product_id, size_label, manufacturer_id, available_jars, reserved_jars) values ('prod-avakaya', 'TEST-FIXTURE-500g', m2, 5, 0);
  perform pg_temp.t_as('7');
  begin perform new_admin_assign_product('prod-avakaya', m4, '', 'capacity move'); perform pg_temp.t_ok('reassign blocked while finished stock exists', false);
  exception when others then perform pg_temp.t_ok('reassign blocked while finished stock exists', sqlerrm like 'Cannot reassign%', sqlerrm); end;
  begin perform new_admin_unassign_product('prod-avakaya', 'cleanup'); perform pg_temp.t_ok('remove blocked while finished stock exists', false);
  exception when others then perform pg_temp.t_ok('remove blocked while finished stock exists', sqlerrm like 'Cannot remove%', sqlerrm); end;
  perform pg_temp.t_service();
  delete from new_product_inventory where product_id = 'prod-avakaya' and size_label = 'TEST-FIXTURE-500g';
  perform pg_temp.t_as('7');
  r := new_admin_assign_product('prod-avakaya', m4, 'moved', 'capacity move');
  perform pg_temp.t_ok('reassign succeeds once clear', (select manufacturer_id = m4 from new_product_manufacturer_map where product_id = 'prod-avakaya'));
  perform pg_temp.t_ok('history REASSIGNED with from/to/reason', exists (select 1 from new_product_manufacturer_map_history where action = 'REASSIGNED' and from_manufacturer_id = m2 and to_manufacturer_id = m4 and reason = 'capacity move'));

  begin perform new_admin_unassign_product('prod-avakaya', ''); perform pg_temp.t_ok('remove needs a reason', false);
  exception when others then perform pg_temp.t_ok('remove needs a reason', sqlerrm like 'A reason is required%', sqlerrm); end;
  begin perform new_admin_unassign_product('prod-magaya', 'no assignment'); perform pg_temp.t_ok('remove of unassigned product errors', false);
  exception when others then perform pg_temp.t_ok('remove of unassigned product errors', sqlerrm like '%no assignment%', sqlerrm); end;
  r := new_admin_unassign_product('prod-avakaya', 'no longer produced here');
  perform pg_temp.t_ok('remove succeeds', not exists (select 1 from new_product_manufacturer_map where product_id = 'prod-avakaya'));
  perform pg_temp.t_ok('history REMOVED recorded', exists (select 1 from new_product_manufacturer_map_history where action = 'REMOVED' and from_manufacturer_id = m4 and reason = 'no longer produced here'));
  perform pg_temp.t_ok('maker still untouched after the full cycle', (select maker is not distinct from v_maker_before from customer_products where id = 'prod-avakaya'));

  -- overview / history / options
  perform pg_temp.t_ok('overview lists all active products', (select count(*) from new_admin_mapping_overview()) = (select count(*) from customer_products));
  perform pg_temp.t_ok('overview shows customer-facing maker separately', (select bool_and(customer_facing_maker is not null) from new_admin_mapping_overview()));
  perform pg_temp.t_ok('options list only approved manufacturers', (select count(*) from new_admin_manufacturer_options()) = (select count(*) from manufacturer_profiles where status = 'APPROVED'));
  perform pg_temp.t_ok('history query returns the product trail (3 rows)', (select count(*) from new_admin_mapping_history('prod-avakaya')) = 3);

  -- history integrity + isolation
  perform pg_temp.t_service();
  begin update new_product_manufacturer_map_history set reason = 'x'; perform pg_temp.t_ok('history is append-only (update)', false);
  exception when others then perform pg_temp.t_ok('history is append-only (update)', true, sqlerrm); end;
  begin delete from new_product_manufacturer_map_history; perform pg_temp.t_ok('history is append-only (delete)', false);
  exception when others then perform pg_temp.t_ok('history is append-only (delete)', true, sqlerrm); end;
  perform pg_temp.t_as('7'); perform new_admin_assign_product('prod-magaya', m2, '', '');
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('manufacturer sees only own assignment rows', (select count(*) from new_product_manufacturer_map) = 1 and (select count(*) from new_product_manufacturer_map_history) >= 1);
  perform pg_temp.t_ok('manufacturer lists own assigned products', (select count(*) from new_my_assigned_products()) = 1);
  begin insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-tomato', '11111111-0000-4000-8000-000000000002'); perform pg_temp.t_ok('manufacturer cannot self-assign', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot self-assign', true, sqlerrm); end;
  begin delete from new_product_manufacturer_map; perform pg_temp.t_ok('manufacturer cannot delete assignments', (select count(*) from new_product_manufacturer_map) = 1);
  exception when others then perform pg_temp.t_ok('manufacturer cannot delete assignments', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker sees no assignments or history', (select count(*) from new_product_manufacturer_map) = 0 and (select count(*) from new_product_manufacturer_map_history) = 0);
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer sees no assignments or history', (select count(*) from new_product_manufacturer_map) = 0 and (select count(*) from new_product_manufacturer_map_history) = 0);

  -- legacy function (used by deployed new-customer-orders): still works, no maker side effect
  perform pg_temp.t_as('4');
  perform new_admin_set_product_manufacturer('prod-tomato', m2, 'legacy path');
  perform pg_temp.t_ok('legacy function still maps for verification admin', exists (select 1 from new_product_manufacturer_map where product_id = 'prod-tomato'));
  perform pg_temp.t_ok('legacy function no longer rewrites maker', (select maker = 'PicklePro Marketplace' from customer_products where id = 'prod-tomato'));
  perform pg_temp.t_ok('legacy path also recorded in history', exists (select 1 from new_product_manufacturer_map_history where product_id = 'prod-tomato' and action = 'ASSIGNED'));
  perform pg_temp.t_as('5');
  begin perform new_admin_set_product_manufacturer('prod-tomato', null); perform pg_temp.t_ok('legacy function still admin-only', false);
  exception when others then perform pg_temp.t_ok('legacy function still admin-only', true, sqlerrm); end;
end $$;
reset role;
do $$ declare s text; begin select 'pass='||count(*) filter (where ok)||' fail='||count(*) filter (where not ok)||coalesce(E'\n'||string_agg(case when not ok then name||': '||left(detail,200) end, E'\n'),'') into s from t_results; raise exception E'MAPPING %', s; end $$;
rollback;
