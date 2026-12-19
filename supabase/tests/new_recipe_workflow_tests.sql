-- PicklePro recipe workflow tests (rolled back). Requires new_mfg_01..03, new_recipe_master_01/02, new_mapping_01, new_recipe_workflow_01.
-- Users: 0002 approved manufacturer, 0004 verification admin, 0005 attacker.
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
declare v_tpl uuid; v_r uuid; v_rep jsonb; n int; v_r2 uuid;
begin
  perform pg_temp.t_service();
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya','11111111-0000-4000-8000-000000000002');
  select id into v_tpl from new_recipe_templates where product_id = 'prod-avakaya';

  -- unknown maturation is never turned into 0
  perform pg_temp.t_as('2');
  v_r := new_recipe_save('prod-avakaya', 100, null, 'unknown maturation', '[{"materialName":"Raw Mango","quantityPerKg":0.5}]'::jsonb);
  perform pg_temp.t_ok('missing maturation stays NULL (not 0) and recipe stays PENDING_VALIDATION',
    (select maturation_days is null and shelf_life_status = 'PENDING_VALIDATION' from new_recipes where id = v_r));
  begin perform new_recipe_submit(v_r); perform pg_temp.t_ok('cannot submit with unknown maturation', false);
  exception when others then perform pg_temp.t_ok('cannot submit with unknown maturation', sqlerrm like '%validated%', sqlerrm); end;
  perform pg_temp.t_service();
  delete from new_recipe_ingredients where recipe_id = v_r;
  delete from new_recipes where id = v_r;

  -- template validation entry (admin only, evidence mandatory)
  perform pg_temp.t_as('2');
  begin perform new_admin_template_set_validation(v_tpl, 180, 7, 'Lab report LR-2026-001', 'Test Lab'); perform pg_temp.t_ok('manufacturer cannot enter template validation', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot enter template validation', sqlerrm like 'Only an administrator%', sqlerrm); end;
  perform pg_temp.t_as('4');
  begin perform new_admin_template_set_validation(v_tpl, 180, 7, 'short', 'Test Lab'); perform pg_temp.t_ok('validation needs evidence', false);
  exception when others then perform pg_temp.t_ok('validation needs evidence', sqlerrm like 'Evidence reference%', sqlerrm); end;
  begin perform new_admin_template_set_validation(v_tpl, 180, 7, 'Lab report LR-2026-001', 'ab'); perform pg_temp.t_ok('validation needs validator name', false);
  exception when others then perform pg_temp.t_ok('validation needs validator name', sqlerrm like 'Name of the food technologist%', sqlerrm); end;
  begin perform new_admin_template_set_validation(v_tpl, null, null, 'Lab report LR-2026-001', 'Test Lab'); perform pg_temp.t_ok('validation needs a value', false);
  exception when others then perform pg_temp.t_ok('validation needs a value', sqlerrm like 'Enter a shelf life%', sqlerrm); end;
  begin perform new_admin_template_set_validation(v_tpl, 5000, 7, 'Lab report LR-2026-001', 'Test Lab'); perform pg_temp.t_ok('out-of-range shelf life rejected', false);
  exception when others then perform pg_temp.t_ok('out-of-range shelf life rejected', true, sqlerrm); end;
  begin perform new_recipe_template_verify(v_tpl); perform pg_temp.t_ok('verify blocked before validation', false);
  exception when others then perform pg_temp.t_ok('verify blocked before validation', sqlerrm like '%validated shelf life%', sqlerrm); end;
  perform new_admin_template_set_validation(v_tpl, 180, null, 'Lab report LR-2026-001', 'Test Lab');
  perform pg_temp.t_ok('shelf life only: maturation stays PENDING', (select shelf_life_status = 'VALIDATED' and maturation_status = 'PENDING_VALIDATION' and maturation_days is null and status = 'UNDER_REVIEW' from new_recipe_templates where id = v_tpl));
  begin perform new_recipe_template_verify(v_tpl); perform pg_temp.t_ok('verify still blocked with maturation pending', false);
  exception when others then perform pg_temp.t_ok('verify still blocked with maturation pending', sqlerrm like '%validated shelf life%', sqlerrm); end;
  perform new_admin_template_set_validation(v_tpl, null, 7, 'Process spec PS-77 rev 2', 'Test Lab');
  perform pg_temp.t_ok('both validated, previous shelf life kept', (select shelf_life_days = 180 and maturation_days = 7 from new_recipe_templates where id = v_tpl));
  perform pg_temp.t_ok('validation entries are recorded with evidence', (select count(*) = 2 and bool_and(entered_by is not null) from new_recipe_template_validations where template_id = v_tpl));
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker cannot read validation entries', (select count(*) = 0 from new_recipe_template_validations));

  -- copy: validated numbers flow in, evidence does NOT (must be recorded on the recipe)
  perform pg_temp.t_as('2');
  v_r := new_recipe_from_template(v_tpl, 'workflow test');
  perform pg_temp.t_ok('copy carries validated shelf life / maturation', (select shelf_life_days = 180 and maturation_days = 7 and shelf_life_status = 'VALIDATED' from new_recipes where id = v_r));
  v_rep := new_recipe_validation_report(v_r);
  perform pg_temp.t_ok('report: not ready without evidence', not (v_rep ->> 'readyForApproval')::boolean and exists (select 1 from jsonb_array_elements(v_rep -> 'checks') c where c ->> 'key' = 'evidence_reference' and not (c ->> 'ok')::boolean), v_rep::text);
  perform pg_temp.t_ok('report: oil, ingredients, unit checks pass for the template', (select bool_and((c ->> 'ok')::boolean) from jsonb_array_elements(v_rep -> 'checks') c where c ->> 'key' in ('oil_specified','ingredients_in_master','quantities_positive','units_kg','preparation_steps')));
  perform pg_temp.t_as('5');
  begin perform new_recipe_validation_report(v_r); perform pg_temp.t_ok('attacker cannot read a validation report', false);
  exception when others then perform pg_temp.t_ok('attacker cannot read a validation report', true, sqlerrm); end;
  begin perform new_recipe_set_evidence(v_r, 'Attacker supplied evidence text'); perform pg_temp.t_ok('attacker cannot set evidence', false);
  exception when others then perform pg_temp.t_ok('attacker cannot set evidence', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_recipe_set_evidence(v_r, 'too short'); perform pg_temp.t_ok('evidence needs 10 characters', false);
  exception when others then perform pg_temp.t_ok('evidence needs 10 characters', sqlerrm like 'Describe the evidence%', sqlerrm); end;
  perform new_recipe_set_evidence(v_r, 'Lab report LR-2026-001 + process spec PS-77 rev 2');
  v_rep := new_recipe_validation_report(v_r);
  perform pg_temp.t_ok('report: ready once evidence recorded', (v_rep ->> 'readyForApproval')::boolean, v_rep::text);

  -- submit, review, evidence gate
  perform new_recipe_submit(v_r);
  begin perform new_recipe_set_evidence(v_r, 'Manufacturer editing after submit'); perform pg_temp.t_ok('manufacturer cannot edit evidence after submit', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot edit evidence after submit', sqlerrm like '%only while the recipe is a draft%', sqlerrm); end;
  perform pg_temp.t_as('4');
  perform pg_temp.t_ok('admin queue lists the submitted recipe', exists (select 1 from new_admin_recipe_queue('SUBMITTED') q where q.recipe_id = v_r and jsonb_array_length(q.ingredients) = 5 and q.template_code is not null));
  perform pg_temp.t_as('2');
  begin perform * from new_admin_recipe_queue('SUBMITTED'); perform pg_temp.t_ok('manufacturer cannot read the admin queue', false);
  exception when others then perform pg_temp.t_ok('manufacturer cannot read the admin queue', sqlerrm = 'Admin only', sqlerrm); end;
  perform pg_temp.t_service();
  update new_recipes set evidence_reference = '' where id = v_r;       -- simulate a recipe that reached review with no evidence
  perform pg_temp.t_as('4');
  begin perform new_recipe_review(v_r, true); perform pg_temp.t_ok('approval blocked without evidence', false);
  exception when others then perform pg_temp.t_ok('approval blocked without evidence', sqlerrm like 'A recipe cannot be approved without an evidence reference%', sqlerrm); end;
  begin perform new_recipe_review(v_r, false, 'x'); perform pg_temp.t_ok('rejection needs a reason', false);
  exception when others then perform pg_temp.t_ok('rejection needs a reason', sqlerrm like 'A rejection reason is required%', sqlerrm); end;
  perform new_recipe_set_evidence(v_r, 'Lab report LR-2026-001 verified by admin');
  perform new_recipe_review(v_r, false, 'Maturation evidence does not cover the sesame oil variant');
  perform pg_temp.t_ok('rejection stores the reason', (select status = 'REJECTED' and rejection_reason like 'Maturation evidence%' from new_recipes where id = v_r));
  perform pg_temp.t_ok('a rejected recipe is not production-eligible', (select not exists (select 1 from new_recipes where product_id = 'prod-avakaya' and status = 'APPROVED')));

  -- second revision -> approval
  perform pg_temp.t_as('2');
  v_r2 := new_recipe_from_template(v_tpl, 'revision after rejection');
  perform pg_temp.t_ok('new draft revision created after rejection', v_r2 <> v_r and (select revision = 2 and status = 'DRAFT' from new_recipes where id = v_r2));
  perform new_recipe_set_evidence(v_r2, 'Lab report LR-2026-001 + oil variant addendum');
  perform new_recipe_submit(v_r2);
  perform pg_temp.t_as('4');
  perform new_recipe_review(v_r2, true);
  perform pg_temp.t_ok('approved with evidence; immutable snapshot written', (select status = 'APPROVED' from new_recipes where id = v_r2) and (select count(*) = 1 from new_recipe_snapshots where recipe_id = v_r2));

  -- audit trail
  perform pg_temp.t_ok('audit: CREATED, EVIDENCE_SET, STATUS_CHANGED (SUBMITTED/APPROVED), INGREDIENT_ADDED present for revision 2',
    (select count(*) filter (where event = 'CREATED') = 1 and count(*) filter (where event = 'EVIDENCE_SET') >= 1
        and count(*) filter (where event = 'STATUS_CHANGED' and to_status = 'SUBMITTED') = 1
        and count(*) filter (where event = 'STATUS_CHANGED' and to_status = 'APPROVED') = 1
        and count(*) filter (where event = 'INGREDIENT_ADDED') = 5 from new_recipe_audit where recipe_id = v_r2));
  perform pg_temp.t_ok('audit: rejection reason + actor role recorded for revision 1', exists (select 1 from new_recipe_audit where recipe_id = v_r and to_status = 'REJECTED' and detail ->> 'rejectionReason' like 'Maturation%' and actor_role = 'admin' and actor = '11111111-0000-4000-8000-000000000004'));
  perform pg_temp.t_ok('audit: approval records the evidence reference', exists (select 1 from new_recipe_audit where recipe_id = v_r2 and to_status = 'APPROVED' and detail ->> 'evidenceReference' like 'Lab report%'));
  perform pg_temp.t_service();
  begin update new_recipe_audit set event = 'x'; perform pg_temp.t_ok('audit is append-only (update)', false);
  exception when others then perform pg_temp.t_ok('audit is append-only (update)', true, sqlerrm); end;
  begin delete from new_recipe_audit; perform pg_temp.t_ok('audit is append-only (delete)', false);
  exception when others then perform pg_temp.t_ok('audit is append-only (delete)', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('manufacturer reads own audit', (select count(*) > 0 from new_recipe_audit));
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker reads no audit', (select count(*) = 0 from new_recipe_audit));
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer reads no audit', (select count(*) = 0 from new_recipe_audit));
  perform pg_temp.t_as('2');
  begin insert into new_recipe_audit (recipe_id, product_id, manufacturer_user_id, event) values (v_r2, 'prod-avakaya', auth.uid(), 'FORGED'); perform pg_temp.t_ok('client cannot forge audit rows', false);
  exception when others then perform pg_temp.t_ok('client cannot forge audit rows', true, sqlerrm); end;
end $$;
reset role;
do $$ declare s text; begin select 'pass='||count(*) filter (where ok)||' fail='||count(*) filter (where not ok)||coalesce(E'\n'||string_agg(case when not ok then name||': '||left(detail,300) end, E'\n'),'') into s from t_results; raise exception E'WORKFLOW %', s; end $$;
rollback;
