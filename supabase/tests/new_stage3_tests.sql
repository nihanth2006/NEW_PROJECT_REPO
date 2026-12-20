-- PicklePro Stage 3 — business-data setup tests (readiness, cost inputs, opening stock, gates). Rolled back.
-- Users: 1 customer, 2 approved manufacturer, 3 approved supplier, 4 verification admin (is_admin), 5 attacker, 7 super admin.
begin;

create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated; grant all on t_results_seq_seq to authenticated;
create temp table t_ctx (k text primary key, v text) on commit drop;
grant all on t_ctx to authenticated;

create function pg_temp.t_as(p_user text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.t_service() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end $$;
create function pg_temp.t_ok(p_name text, p_ok boolean, p_detail text default '') returns void language sql as $$
  insert into t_results (name, ok, detail) values (p_name, coalesce(p_ok, false), coalesce(p_detail, ''));
$$;
create function pg_temp.t_set(p_k text, p_v text) returns void language sql as $$
  insert into t_ctx values (p_k, p_v) on conflict (k) do update set v = excluded.v;
$$;
create function pg_temp.t_get(p_k text) returns text language sql as $$ select v from t_ctx where k = p_k $$;


do $$
declare j jsonb; s text; v_id uuid; v_id2 uuid; v_n int; v_lot jsonb; pr jsonb; v_tpl uuid; v_pid text := 'prod-avakaya'; v_pid2 text := 'prod-amla'; v_mat text; u text; r text;
begin
  select material_key into v_mat from public.new_ingredient_master order by material_key limit 1;
  -- ===== readiness: authorization =====
  perform pg_temp.t_service(); execute 'set local role anon'; s := 'none';
  begin perform new_admin_product_readiness(); s := 'allowed'; exception when others then s := sqlstate; end;
  execute 'reset role'; perform pg_temp.t_ok('anonymous denied readiness', s = '42501', s);
  foreach u in array array['1','2','3','5'] loop
    perform pg_temp.t_as(u);
    begin perform new_admin_product_readiness(); r := 'allowed'; exception when others then r := sqlstate; end;
    perform pg_temp.t_ok('user ' || u || ' (non-admin) denied readiness', r = '42501', r);
  end loop;
  perform pg_temp.t_as('4'); j := new_admin_product_readiness();
  perform pg_temp.t_ok('admin sees all 56 products', jsonb_array_length(j -> 'products') = 56 and (j #>> '{summary,products}')::int = 56, (j -> 'summary')::text);
  perform pg_temp.t_as('7'); j := new_admin_product_readiness();
  perform pg_temp.t_ok('super admin sees readiness', jsonb_array_length(j -> 'products') = 56, '');

  -- ===== readiness: unverified data stays NULL / missing =====
  pr := (select p from jsonb_array_elements(j -> 'products') p where p ->> 'productId' = v_pid);
  perform pg_temp.t_ok('unvalidated product: shelf life NULL (not 0), status pending, listed as missing', (pr -> 'shelfLifeDays') = 'null'::jsonb and pr ->> 'shelfLifeStatus' = 'PENDING_VALIDATION'
     and (pr -> 'missing') @> '["shelfLifeValidated","maturationValidated","manufacturerAssigned","recipeApproved","packagingCostApproved","labourCostApproved","openingStockPresent"]'::jsonb, pr::text);
  perform pg_temp.t_ok('nothing is ready for production while data is missing', (j #>> '{summary,readyForProduction}')::int = 0 and (j #>> '{summary,fullyComplete}')::int = 0, (j -> 'summary')::text);

  -- ===== evidence-backed validation raises completion (existing admin RPC) =====
  select id into v_tpl from public.new_recipe_templates where product_id = v_pid;
  perform pg_temp.t_as('7');
  perform new_admin_template_set_validation(v_tpl, 365, 14, 'Lab report FSSAI-LAB-0001 dated 2026-01-10', 'Test Food Technologist');
  j := new_admin_product_readiness();
  pr := (select p from jsonb_array_elements(j -> 'products') p where p ->> 'productId' = v_pid);
  perform pg_temp.t_ok('validated shelf life/maturation with evidence reflected', (pr -> 'checks' ->> 'shelfLifeValidated')::boolean and (pr -> 'checks' ->> 'evidenceRecorded')::boolean and (pr ->> 'shelfLifeDays')::int = 365, pr::text);
  begin perform new_admin_template_set_validation(v_tpl, 100, 5, 'short', 'X'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('validation without proper evidence is refused', s <> 'allowed', s);

  -- ===== mapping only to genuinely approved manufacturers =====
  begin perform new_admin_assign_product(v_pid, '11111111-0000-4000-8000-000000000005', 'x', 'test'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('cannot assign a product to a non-manufacturer / unapproved user', s <> 'allowed', s);
  perform pg_temp.t_as('4');
  begin perform new_admin_assign_product(v_pid, '11111111-0000-4000-8000-000000000002', 'x', 'test'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('verification admin (not super admin) cannot assign', s <> 'allowed', s);
  perform pg_temp.t_as('7'); perform new_admin_assign_product(v_pid, '11111111-0000-4000-8000-000000000002', 'test assignment', 'initial assignment');
  j := new_admin_product_readiness(); pr := (select p from jsonb_array_elements(j -> 'products') p where p ->> 'productId' = v_pid);
  perform pg_temp.t_ok('approved manufacturer assignment reflected', (pr -> 'checks' ->> 'manufacturerAssigned')::boolean, pr ->> 'manufacturerName');

  -- ===== cost inputs =====
  perform pg_temp.t_as('1');
  begin perform new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', 12, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('customer cannot enter costs', s = '42501', s);
  perform pg_temp.t_as('2');
  begin perform new_cost_input_save(v_pid2, 'PACKAGING', '500 g', 'PER_JAR', 12, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('manufacturer cannot enter costs for a product not assigned to them', s = '42501', s);
  begin perform new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', 0, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('zero amount refused (unknown stays unentered)', s = '22023', s);
  begin perform new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', null, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('null amount refused', s = '22023', s);
  begin perform new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', -5, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('negative amount refused', s = '22023', s);
  begin perform new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', 12, 'short'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('missing evidence refused', s = '22023', s);
  begin perform new_cost_input_save(v_pid, 'FREIGHT', '500 g', 'PER_JAR', 12, 'Invoice INV-100 jar supplier'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('unknown cost kind refused', s = '23514', s);
  v_id := new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', 12, 'Invoice INV-100 jar supplier');
  v_id2 := new_cost_input_save(v_pid, 'PACKAGING', '500 g', 'PER_JAR', 13, 'Invoice INV-101 revised price');
  perform pg_temp.t_ok('second save is a new version, first untouched', (select version from new_product_cost_inputs where id = v_id2) = 2 and (select amount_inr from new_product_cost_inputs where id = v_id) = 12, '');
  perform pg_temp.t_ok('entered value is PENDING_VALIDATION', (select status from new_product_cost_inputs where id = v_id) = 'PENDING_VALIDATION', '');
  begin perform new_cost_input_review(v_id, true, ''); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('manufacturer cannot approve cost inputs', s = '42501', s);
  perform pg_temp.t_as('4');
  begin perform new_cost_input_review(v_id, true, ''); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('verification admin (not super admin) cannot approve', s = '42501', s);
  perform pg_temp.t_as('7');
  v_n := (select count(*) from new_product_cost_inputs where product_id = v_pid);
  perform pg_temp.t_ok('super admin can read the manufacturer''s pending inputs', v_n = 2, v_n::text);
  perform new_cost_input_review(v_id2, true, 'verified against invoice');
  begin perform new_cost_input_review(v_id2, false, 'again'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('already reviewed value cannot be reviewed again', s = 'P0001', s);
  begin perform new_cost_input_review(v_id, false, ''); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('rejection requires a reason', s = '22023', s);
  perform new_cost_input_review(v_id, false, 'superseded by version 2');
  j := new_admin_product_readiness(); pr := (select p from jsonb_array_elements(j -> 'products') p where p ->> 'productId' = v_pid);
  perform pg_temp.t_ok('approved packaging cost reflected; labour still missing', (pr -> 'checks' ->> 'packagingCostApproved')::boolean and not (pr -> 'checks' ->> 'labourCostApproved')::boolean and (pr -> 'missing') @> '["labourCostApproved"]'::jsonb, (pr -> 'missing')::text);
  -- separation of duties: a super admin cannot approve their own entry
  v_id := new_cost_input_save(v_pid, 'LABOUR', '', 'PER_BATCH', 800, 'Payroll sheet PAY-2026-12 week 1');
  begin perform new_cost_input_review(v_id, true, 'self'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('cannot approve a value you entered yourself', s = '42501', s);
  -- immutability + audit
  perform pg_temp.t_service();
  begin update new_product_cost_inputs set amount_inr = 1 where id = v_id2; s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('approved cost input cannot be edited', s = '42501', s);
  begin delete from new_product_cost_inputs where id = v_id2; s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('cost input cannot be deleted', s = '42501', s);
  begin update new_product_cost_input_history set event = 'X'; s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('cost history is append-only', s = '42501', s);
  perform pg_temp.t_ok('history recorded entered/approved/rejected events', (select count(distinct event) from new_product_cost_input_history where product_id = v_pid) = 3, '');
  perform pg_temp.t_as('5');
  begin insert into new_product_cost_inputs (product_id, cost_kind, basis, amount_inr, evidence_reference, entered_by) values (v_pid, 'LABOUR', 'PER_KG', 5, 'forged forged forged', '11111111-0000-4000-8000-000000000005'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('clients cannot write cost tables directly', s = '42501', s);
  perform pg_temp.t_ok('unrelated user cannot read cost inputs', (select count(*) from new_product_cost_inputs) = 0, '');

  -- ===== opening stock =====
  perform pg_temp.t_as('1');
  begin perform new_raw_opening_stock(v_mat, 10, null, null, 'Shelf A', 'Count sheet CS-1 counted by A on 2026-12-01'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('customer cannot record opening stock', s = '42501', s);
  perform pg_temp.t_as('2');
  begin perform new_raw_opening_stock(v_mat, 0, null, null, 'A', 'Count sheet CS-1 counted by A on 2026-12-01'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('zero quantity refused', s = '22023', s);
  begin perform new_raw_opening_stock(v_mat, 10, null, null, 'A', 'short'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('opening stock needs evidence of a physical count', s = '22023', s);
  begin perform new_raw_opening_stock(v_mat, 10, null, current_date - 1, 'A', 'Count sheet CS-1 counted by A on 2026-12-01'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('expired stock refused', s = '22023', s);
  begin perform new_raw_opening_stock('no-such-ingredient', 10, null, null, 'A', 'Count sheet CS-1 counted by A on 2026-12-01'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('unknown ingredient refused', s = 'P0002', s);
  begin perform new_raw_opening_stock(v_mat, 10, 0, null, 'A', 'Count sheet CS-1 counted by A on 2026-12-01'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('zero unit cost refused (leave empty if unknown)', s = '22023', s);
  v_lot := new_raw_opening_stock(v_mat, 25, null, null, 'Shelf A', 'Count sheet CS-1 counted by A on 2026-12-01');
  perform pg_temp.t_ok('opening stock recorded with price left NULL', (select unit_cost is null and on_hand_quantity = 25 and received_quantity = 25 from new_raw_material_lots where id = (v_lot ->> 'lotId')::uuid), v_lot::text);
  perform pg_temp.t_ok('ledger has a RECEIVED opening_stock entry', (select count(*) from new_raw_material_ledger where lot_id = (v_lot ->> 'lotId')::uuid and entry_type = 'RECEIVED' and ref_type = 'opening_stock') = 1, '');
  perform pg_temp.t_ok('unpriced lot is not counted as priced', (v_lot ->> 'priced')::boolean = false, '');

  -- ===== existing hard gates still hold with missing data =====
  perform pg_temp.t_as('2');
  begin perform new_start_production(v_pid, 10); s := 'allowed'; exception when others then s := sqlstate || ' ' || sqlerrm; end;
  perform pg_temp.t_ok('production blocked without an approved recipe', s like 'P0001%No approved recipe%', s);
  perform pg_temp.t_service();
  begin insert into new_recipes (manufacturer_user_id, product_id, status, revision, process_notes, evidence_reference) values ('11111111-0000-4000-8000-000000000002', v_pid2, 'APPROVED', 1, '', 'Evidence ref 0000000001'); s := 'allowed'; exception when others then s := sqlstate || ' ' || sqlerrm; end;
  perform pg_temp.t_ok('recipe cannot be APPROVED with unvalidated shelf life/maturation', s like 'P0001%validated%', s);
  perform pg_temp.t_as('2');
  j := new_mrp_plan(jsonb_build_array(jsonb_build_object('productId', v_pid, 'plannedKg', 10)));
  perform pg_temp.t_ok('MRP does not plan products without an approved recipe', jsonb_array_length(j -> 'productsWithoutApprovedRecipe') = 1 and jsonb_array_length(j -> 'materials') = 0, left(j::text, 200));
  perform pg_temp.t_as('7'); j := new_admin_product_readiness();
  perform pg_temp.t_ok('readiness: still nothing ready for production', (j #>> '{summary,readyForProduction}')::int = 0, (j -> 'summary')::text);
end $$;
reset role;

select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail,
       string_agg(name || ' :: ' || left(detail, 220), E'\n') filter (where not ok) as failures from t_results;
rollback;
