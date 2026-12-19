-- PicklePro recipe master tests (rolled back). Requires new_mfg_01..03 + new_recipe_master_01/02. Users: 0002 approved manufacturer, 0004 admin, 0005 attacker.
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
declare v_tpl uuid; v_tpl2 uuid; v_r uuid; v_r2 uuid; n int; s text; v_ing int; v_raised boolean; v_mrp jsonb;
begin
  perform pg_temp.t_service();
  delete from new_product_manufacturer_map where product_id in ('prod-avakaya','prod-magaya');
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya','11111111-0000-4000-8000-000000000002');
  select id into v_tpl from new_recipe_templates where product_id='prod-avakaya';
  select id into v_tpl2 from new_recipe_templates where product_id='prod-magaya';

  -- seed integrity
  perform pg_temp.t_ok('56 templates, all DRAFT/PENDING_VALIDATION, none verified',
    (select count(*)=56 and bool_and(status='DRAFT' and shelf_life_status='PENDING_VALIDATION' and shelf_life_days is null and verified_by is null) from new_recipe_templates));
  perform pg_temp.t_ok('every template product exists and is unique', (select count(distinct product_id)=56 from new_recipe_templates));
  perform pg_temp.t_ok('71 ingredients, no duplicate keys', (select count(*)=71 and count(distinct material_key)=71 from new_ingredient_master));
  perform pg_temp.t_ok('every template ingredient maps to the master (FK) and quantities are positive',
    (select count(*)>0 and bool_and(quantity_per_kg>0) from new_recipe_template_ingredients));
  perform pg_temp.t_ok('7 non-veg templates', (select count(*)=7 from new_recipe_templates where classification='NON_VEGETARIAN'));
  perform pg_temp.t_ok('no recipe, no approved recipe created by the seed', (select count(*)=0 from new_recipes));

  -- RLS reads
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker (not approved) sees no templates', (select count(*)=0 from new_recipe_templates));
  perform pg_temp.t_ok('attacker sees no ingredient master', (select count(*)=0 from new_ingredient_master));
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer sees no templates', (select count(*)=0 from new_recipe_templates));
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('approved manufacturer sees 56 templates', (select count(*)=56 from new_recipe_templates));
  perform pg_temp.t_ok('approved manufacturer sees ingredient master', (select count(*)=71 from new_ingredient_master));
  begin insert into new_recipe_templates (product_id, template_code, classification) values ('prod-magaya','X','VEGETARIAN');
    perform pg_temp.t_ok('manufacturer cannot write templates', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot write templates', true, sqlerrm); end;
  begin update new_ingredient_master set category='X'; get diagnostics n = row_count; perform pg_temp.t_ok('manufacturer cannot edit ingredient master', n=0, n::text);
  exception when others then perform pg_temp.t_ok('manufacturer cannot edit ingredient master', true, sqlerrm); end;

  -- copy template -> draft
  perform pg_temp.t_as('5');
  begin perform new_recipe_from_template(v_tpl); perform pg_temp.t_ok('non-manufacturer cannot copy a template', false);
  exception when others then perform pg_temp.t_ok('non-manufacturer cannot copy a template', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_recipe_from_template(v_tpl2); perform pg_temp.t_ok('copy refused for a product not assigned to the manufacturer', false);
  exception when others then perform pg_temp.t_ok('copy refused for a product not assigned to the manufacturer', true, sqlerrm); end;
  v_r := new_recipe_from_template(v_tpl, 'initial copy');
  select count(*) into v_ing from new_recipe_ingredients where recipe_id=v_r;
  perform pg_temp.t_ok('copy creates a DRAFT with ingredients', (select status='DRAFT' and revision=1 from new_recipes where id=v_r) and v_ing = (select count(*) from new_recipe_template_ingredients where template_id=v_tpl), v_ing::text);
  perform pg_temp.t_ok('copied recipe has NULL shelf life and PENDING_VALIDATION',
    (select shelf_life_days is null and shelf_life_status='PENDING_VALIDATION' from new_recipes where id=v_r));
  perform pg_temp.t_ok('details copied (process, qc, safety) and template linked',
    (select jsonb_array_length(process)>5 and jsonb_array_length(quality_control)>0 and food_safety ? 'ccps' and template_id=v_tpl from new_recipe_details where recipe_id=v_r));
  perform pg_temp.t_ok('quantity_per_kg matches template (Raw Mango 0.8267)',
    (select quantity_per_kg=0.8267 from new_recipe_ingredients where recipe_id=v_r and material_key='raw mango'));
  perform pg_temp.t_ok('copy again edits the same draft (no duplicate draft)',
    new_recipe_from_template(v_tpl, 'again') = v_r and (select count(*)=1 from new_recipes where product_id='prod-avakaya'));

  -- D2: cannot submit while shelf life is pending
  begin perform new_recipe_submit(v_r); perform pg_temp.t_ok('submit blocked while shelf life PENDING_VALIDATION', false);
  exception when others then perform pg_temp.t_ok('submit blocked while shelf life PENDING_VALIDATION', sqlerrm like '%validated%', sqlerrm); end;
  perform pg_temp.t_ok('recipe still DRAFT after blocked submit', (select status='DRAFT' from new_recipes where id=v_r));

  -- Existing contract unchanged: saving with validated numbers still submits and is approvable
  perform new_recipe_save('prod-avakaya', 180, 7, 'validated trial', '[{"materialName":"Raw Mango","quantityPerKg":0.8267}]'::jsonb);
  perform pg_temp.t_ok('save with numbers => VALIDATED', (select shelf_life_status='VALIDATED' from new_recipes where id=v_r));
  perform new_recipe_submit(v_r);
  perform pg_temp.t_ok('validated recipe submits', (select status='SUBMITTED' from new_recipes where id=v_r));
  perform pg_temp.t_as('4');
  perform new_recipe_set_evidence(v_r, 'Fixture evidence: lab report TEST-LR-001'); perform new_recipe_review(v_r, true, null);
  perform pg_temp.t_ok('admin approves; snapshot written', (select status='APPROVED' from new_recipes where id=v_r) and (select count(*)=1 from new_recipe_snapshots where recipe_id=v_r));

  -- MRP uses the approved recipe
  perform pg_temp.t_as('2');
  v_mrp := new_mrp_plan('[{"productId":"prod-avakaya","plannedKg":10}]'::jsonb);
  perform pg_temp.t_ok('MRP reads the approved recipe (Raw Mango 8.267 kg for 10 kg)', v_mrp::text like '%8.267%', left(v_mrp::text,200));

  -- new revision after approval; approved version is not overwritten
  v_r2 := new_recipe_from_template(v_tpl, 'revision 2');
  perform pg_temp.t_ok('copy after approval creates revision 2, approved v1 untouched',
    v_r2 <> v_r and (select revision=2 and status='DRAFT' from new_recipes where id=v_r2) and (select status='APPROVED' and shelf_life_days=180 from new_recipes where id=v_r));

  -- template immutability
  perform pg_temp.t_service();
  update new_recipe_templates set status='UNDER_REVIEW' where id=v_tpl2;
  perform pg_temp.t_as('2');
  begin perform new_recipe_template_verify(v_tpl2); perform pg_temp.t_ok('manufacturer cannot verify a template', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot verify a template', true, sqlerrm); end;
  perform pg_temp.t_as('4');
  begin perform new_recipe_template_verify(v_tpl2); perform pg_temp.t_ok('template cannot be verified before shelf life/maturation are validated', false);
  exception when others then perform pg_temp.t_ok('template cannot be verified before shelf life/maturation are validated', sqlerrm like '%validated shelf life%', sqlerrm); end;
  perform new_admin_template_set_validation(v_tpl2, 120, 5, 'Fixture: lab report TEST-LR-002', 'Test Laboratory');
  perform new_recipe_template_verify(v_tpl2);
  perform pg_temp.t_ok('admin verifies template', (select status='VERIFIED' and verified_by is not null from new_recipe_templates where id=v_tpl2));
  perform pg_temp.t_service();
  begin update new_recipe_templates set classification='NON_VEGETARIAN' where id=v_tpl2; perform pg_temp.t_ok('verified template is read-only', false);
  exception when others then perform pg_temp.t_ok('verified template is read-only', true, sqlerrm); end;
  begin update new_recipe_template_ingredients set quantity_per_kg=9 where template_id=v_tpl2; perform pg_temp.t_ok('verified template ingredients are read-only', false);
  exception when others then perform pg_temp.t_ok('verified template ingredients are read-only', true, sqlerrm); end;
  begin delete from new_recipe_templates where id=v_tpl2; perform pg_temp.t_ok('verified template cannot be deleted', false);
  exception when others then perform pg_temp.t_ok('verified template cannot be deleted', true, sqlerrm); end;
  begin perform 1 from new_recipe_template_ingredients where false; insert into new_recipe_template_ingredients (template_id, material_key, material_name, quantity_per_kg, finished_g_per_kg) values (v_tpl,'not in master','x',1,1);
    perform pg_temp.t_ok('unknown ingredient rejected (master FK)', false);
  exception when others then perform pg_temp.t_ok('unknown ingredient rejected (master FK)', true, sqlerrm); end;
end $$;

select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail from t_results;
select seq, name, detail from t_results where not ok order by seq;
rollback;
