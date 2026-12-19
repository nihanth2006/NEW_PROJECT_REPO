-- PicklePro Manufacturer Module — recipes / production / maturation / QC / finished stock / FIFO allocation tests (rolled back).
-- Requires new_mfg_01..03 + customer module. Users: 0001 customer, 0002 approved manufacturer, 0004 admin, 0005 attacker.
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
create function pg_temp.t_preserve(p_b uuid) returns void language plpgsql as $$
begin
  perform new_preservation_add_observation(p_b, 'Fixture inspection: surface clean, no mould');
  perform new_preservation_complete(p_b, '');
end $$;


do $$
declare v_recipe uuid; v_recipe2 uuid; v_j jsonb; v_b uuid; v_b2 uuid; st text; n numeric; v_snap int; v_lotold uuid; v_lotnew uuid; v_chk jsonb; v_chk2 jsonb;
begin
  perform pg_temp.t_service();
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya','11111111-0000-4000-8000-000000000002'), ('prod-magaya','11111111-0000-4000-8000-000000000002');
  -- raw lots (inserted as the service role; ledger rows via the single posting function)
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity, received_at, expiry_date)
    values ('11111111-0000-4000-8000-000000000002','Mango','mango',40, now() - interval '30 days', current_date - 1) returning id into v_lotold;
  perform new_raw_ledger_post(v_lotold, 'RECEIVED', 40, 'seed', 'old', 'expired lot', null);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity, received_at)
    values ('11111111-0000-4000-8000-000000000002','Mango','mango',100, now() - interval '5 days') returning id into v_lotnew;
  perform new_raw_ledger_post(v_lotnew, 'RECEIVED', 100, 'seed', 'new', 'good lot', null);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity) values ('11111111-0000-4000-8000-000000000002','Chilli Powder','chilli powder',50);
  perform new_raw_ledger_post((select id from new_raw_material_lots where material_key='chilli powder'), 'RECEIVED', 50, 'seed', 'c', 'x', null);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity) values ('11111111-0000-4000-8000-000000000002','Salt','salt',30);
  perform new_raw_ledger_post((select id from new_raw_material_lots where material_key='salt'), 'RECEIVED', 30, 'seed', 's', 'x', null);
  perform pg_temp.t_set('lotold', v_lotold::text); perform pg_temp.t_set('lotnew', v_lotnew::text);

  -- recipes
  perform pg_temp.t_as('5');
  begin perform new_recipe_save('prod-avakaya', 180, 0, '', '[{"materialName":"Mango","quantityPerKg":0.6}]'::jsonb); perform pg_temp.t_ok('non-manufacturer cannot create recipes', false, 'ok');
  exception when others then perform pg_temp.t_ok('non-manufacturer cannot create recipes', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_recipe_save('prod-avakaya', 180, 0, '', '[]'::jsonb); perform pg_temp.t_ok('recipe needs ingredients', false, 'ok');
  exception when others then perform pg_temp.t_ok('recipe needs ingredients', true, sqlerrm); end;
  begin perform new_recipe_save('prod-gongura', 180, 0, '', '[{"materialName":"Gongura","quantityPerKg":1}]'::jsonb); perform pg_temp.t_ok('cannot write recipe for unassigned product', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot write recipe for unassigned product', true, sqlerrm); end;
  v_chk := new_production_check('prod-avakaya', 10);
  perform pg_temp.t_ok('production check blocks products without approved recipe', (v_chk ->> 'ok')::boolean = false, v_chk::text);
  v_recipe := new_recipe_save('prod-avakaya', 180, 0, 'Mix and fill', '[{"materialName":"Mango","quantityPerKg":0.6},{"materialName":"Chilli Powder","quantityPerKg":0.1},{"materialName":"Salt","quantityPerKg":0.05}]'::jsonb);
  perform pg_temp.t_set('recipe', v_recipe::text);
  begin perform new_start_production('prod-avakaya', 10); perform pg_temp.t_ok('cannot produce from unapproved (draft) recipe', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot produce from unapproved (draft) recipe', true, sqlerrm); end;
  perform new_recipe_submit(v_recipe);
  begin perform new_recipe_review(v_recipe, true); perform pg_temp.t_ok('manufacturer cannot approve own recipe', false, 'ok');
  exception when others then perform pg_temp.t_ok('manufacturer cannot approve own recipe', true, sqlerrm); end;
  begin perform new_recipe_save('prod-avakaya', 100, 0, '', '[{"materialName":"Mango","quantityPerKg":1}]'::jsonb); perform pg_temp.t_ok('submitted recipe is locked during review', false, 'ok');
  exception when others then perform pg_temp.t_ok('submitted recipe is locked during review', true, sqlerrm); end;
  perform pg_temp.t_as('4');
  begin perform new_recipe_review(v_recipe, false, ''); perform pg_temp.t_ok('rejection needs a reason', false, 'ok');
  exception when others then perform pg_temp.t_ok('rejection needs a reason', true, sqlerrm); end;
  perform new_recipe_set_evidence(v_recipe, 'Fixture evidence: lab report TEST-LR-001'); perform new_recipe_review(v_recipe, true);
  select count(*) into v_snap from new_recipe_snapshots where recipe_id = v_recipe;
  perform pg_temp.t_ok('admin approval freezes an internal snapshot', v_snap = 1 and (select status = 'APPROVED' from new_recipes where id = v_recipe), '');
  perform pg_temp.t_as('2');
  v_recipe2 := new_recipe_save('prod-magaya', 90, 3, 'Matures 3 days', '[{"materialName":"Mango","quantityPerKg":0.5}]'::jsonb);
  perform new_recipe_submit(v_recipe2);
  perform pg_temp.t_as('4'); perform new_recipe_set_evidence(v_recipe2, 'Fixture evidence: lab report TEST-LR-001'); perform new_recipe_review(v_recipe2, true);

  -- production verification & FIFO consumption (expired lot skipped)
  perform pg_temp.t_as('2');
  v_chk := new_production_check('prod-avakaya', 1000);
  perform pg_temp.t_ok('verification reports shortfall for oversized plan', (v_chk ->> 'ok')::boolean = false and jsonb_array_length(v_chk -> 'errors') >= 1, v_chk ->> 'errors');
  v_chk2 := new_production_check('prod-avakaya', 100);
  perform pg_temp.t_ok('verification ignores the expired lot (usable mango = 100, not 140)', (v_chk2 ->> 'ok')::boolean and (select (e ->> 'available')::numeric from jsonb_array_elements(v_chk2 -> 'requirements') e where e ->> 'materialKey' = 'mango') = 100, v_chk2::text);
  select count(*) into n from new_production_batches;
  begin perform new_start_production('prod-avakaya', 500); perform pg_temp.t_ok('start production fails atomically when stock is short', false, 'ok');
  exception when others then perform pg_temp.t_ok('start production fails atomically when stock is short', (select count(*) from new_production_batches) = n and (select on_hand_quantity from new_raw_material_lots where id = v_lotnew) = 100, sqlerrm); end;
  v_j := new_start_production('prod-avakaya', 100, 'Hall A', 'first batch', current_date - 10);
  v_b := (v_j ->> 'batchId')::uuid; perform pg_temp.t_set('batchA', v_b::text);
  perform pg_temp.t_ok('batch gets a unique generated code', (v_j ->> 'batchCode') ~ '^PB-[0-9]{6}-[0-9]{4}$', v_j ->> 'batchCode');
  perform pg_temp.t_ok('raw lots consumed per recipe (mango 60, chilli 10, salt 5)', (select on_hand_quantity from new_raw_material_lots where id = v_lotnew) = 40
     and (select on_hand_quantity from new_raw_material_lots where material_key = 'chilli powder') = 40 and (select on_hand_quantity from new_raw_material_lots where material_key = 'salt') = 25, '');
  perform pg_temp.t_ok('expired lot untouched by FIFO', (select on_hand_quantity from new_raw_material_lots where id = v_lotold) = 40, '');
  perform pg_temp.t_ok('ledger shows RESERVED then CONSUMED for the batch and traceable lots', (select count(*) from new_raw_material_ledger where ref_type = 'batch' and ref_id = v_b::text and entry_type = 'RESERVED') = 3
     and (select count(*) from new_raw_material_ledger where ref_type = 'batch' and ref_id = v_b::text and entry_type = 'CONSUMED') = 3
     and (select count(*) from new_batch_lot_consumption where batch_id = v_b) = 3, '');
  perform pg_temp.t_ok('no stock left reserved after consumption', (select coalesce(sum(reserved_quantity), 0) from new_raw_material_lots) = 0, '');
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.5, 'x', '{"500 g":10}'::jsonb); perform pg_temp.t_ok('QC blocked before production is completed', false, 'ok');
  exception when others then perform pg_temp.t_ok('QC blocked before production is completed', true, sqlerrm); end;
  begin perform new_complete_production(v_b, 200, 0); perform pg_temp.t_ok('produced quantity sanity cap', false, 'ok');
  exception when others then perform pg_temp.t_ok('produced quantity sanity cap', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_complete_production(v_b, 90, 5); perform pg_temp.t_ok('other users cannot complete my batch', false, 'ok');
  exception when others then perform pg_temp.t_ok('other users cannot complete my batch', true, sqlerrm); end;
  perform pg_temp.t_ok('attacker sees no recipes, batches, consumption or finished stock', not exists (select 1 from new_recipes) and not exists (select 1 from new_production_batches)
     and not exists (select 1 from new_batch_lot_consumption) and not exists (select 1 from new_finished_batch_stock) and not exists (select 1 from new_quality_inspections), '');
  perform pg_temp.t_as('2');
  select status into st from new_complete_production(v_b, 90, 5);
  perform pg_temp.t_ok('no maturation -> goes straight to QC_PENDING', st = 'QC_PENDING', st);

  -- QC rules
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, null, 3.5, '', '{"500 g":10}'::jsonb); perform pg_temp.t_ok('approval requires all sensory fields', false, 'ok');
  exception when others then perform pg_temp.t_ok('approval requires all sensory fields', true, sqlerrm); end;
  begin perform new_qc_inspect(v_b, 'APPROVED', 2, 4, 4, 4, 3.5, '', '{"500 g":10}'::jsonb); perform pg_temp.t_ok('a sensory score below 3 cannot be approved', false, 'ok');
  exception when others then perform pg_temp.t_ok('a sensory score below 3 cannot be approved', true, sqlerrm); end;
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.5, '', '{"500 g":500}'::jsonb); perform pg_temp.t_ok('cannot fill more jars than produced kg', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot fill more jars than produced kg', true, sqlerrm); end;
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.5, '', '{"2 kg":5}'::jsonb); perform pg_temp.t_ok('unknown jar size rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('unknown jar size rejected', true, sqlerrm); end;
  begin perform new_qc_inspect(v_b, 'REJECTED', null, null, null, null, null, '', null); perform pg_temp.t_ok('rejection requires notes', false, 'ok');
  exception when others then perform pg_temp.t_ok('rejection requires notes', true, sqlerrm); end;
  v_j := new_qc_inspect(v_b, 'NEEDS_REVIEW', 3, 3, 3, 3, 4.1, 'pH slightly high, retest', null);
  perform pg_temp.t_ok('NEEDS_REVIEW holds the batch without exposing stock', v_j ->> 'batchStatus' = 'NEEDS_REVIEW' and not exists (select 1 from new_finished_batch_stock where batch_id = v_b)
     and coalesce((select sum(available_jars) from new_product_inventory where product_id = 'prod-avakaya'), 0) = 0, v_j::text);
  perform pg_temp.t_preserve(v_b);
  v_j := new_qc_inspect(v_b, 'APPROVED', 4, 5, 4, 4, 3.6, 'Good', '{"250 g":20,"500 g":10,"1 kg":5}'::jsonb);
  perform pg_temp.t_ok('re-inspection approves and creates finished stock per size', v_j ->> 'batchStatus' = 'QC_APPROVED' and (select count(*) from new_finished_batch_stock where batch_id = v_b) = 3, v_j::text);
  perform pg_temp.t_ok('expiry derived from recipe shelf life (production date + 180)', (select expiry_date = current_date - 10 + 180 and manufactured_on = current_date - 10 from new_finished_batch_stock where batch_id = v_b and size_label = '500 g'), '');
  perform pg_temp.t_ok('QC-approved jars feed customer inventory', (select available_jars from new_product_inventory where product_id = 'prod-avakaya' and size_label = '500 g' and manufacturer_id = '11111111-0000-4000-8000-000000000002') = 10
     and (select available_jars from new_product_inventory where product_id = 'prod-avakaya' and size_label = '250 g') = 20, '');
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.6, '', '{"500 g":1}'::jsonb); perform pg_temp.t_ok('a finished batch cannot be inspected twice', false, 'ok');
  exception when others then perform pg_temp.t_ok('a finished batch cannot be inspected twice', true, sqlerrm); end;
  begin update new_quality_inspections set result = 'REJECTED'; perform pg_temp.t_ok('inspection records are immutable', false, 'ok');
  exception when others then perform pg_temp.t_ok('inspection records are immutable', true, sqlerrm); end;
  begin perform new_manufacturer_set_stock('prod-avakaya', '500 g', 9999); perform pg_temp.t_ok('manual stock setting is disabled', false, 'ok');
  exception when others then perform pg_temp.t_ok('manual stock setting is disabled', true, sqlerrm); end;
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer cannot read batches or finished stock', not exists (select 1 from new_production_batches) and not exists (select 1 from new_finished_batch_stock), '');

  -- maturation
  perform pg_temp.t_as('2');
  v_j := new_start_production('prod-magaya', 20, 'Hall B', '', current_date);
  v_b2 := (v_j ->> 'batchId')::uuid;
  select status into st from new_complete_production(v_b2, 19, 1);
  perform pg_temp.t_ok('batch with maturation goes to MATURING', st = 'MATURING', st);
  begin perform new_batch_ready_for_qc(v_b2); perform pg_temp.t_ok('cannot send to QC before maturation date', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot send to QC before maturation date', true, sqlerrm); end;
  begin perform new_qc_inspect(v_b2, 'APPROVED', 4, 4, 4, 4, 3.6, '', '{"500 g":10}'::jsonb); perform pg_temp.t_ok('cannot approve an immature batch', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot approve an immature batch', true, sqlerrm); end;
  perform pg_temp.t_service();
  update new_production_batches set production_date = current_date - 3, eligible_date = current_date where id = v_b2;
  perform pg_temp.t_as('2');
  select status into st from new_batch_ready_for_qc(v_b2);
  perform pg_temp.t_ok('after maturation date the batch can enter QC', st = 'QC_PENDING', st);
  v_j := new_qc_inspect(v_b2, 'REJECTED', 2, 3, 3, 3, 4.9, 'Mould on surface', null);
  perform pg_temp.t_ok('REJECTED batch creates no sellable stock', v_j ->> 'batchStatus' = 'QC_REJECTED' and not exists (select 1 from new_finished_batch_stock where batch_id = v_b2), '');

  -- second approved batch for FIFO (newer)
  v_j := new_start_production('prod-avakaya', 40, 'Hall A', '', current_date);
  perform new_complete_production((v_j ->> 'batchId')::uuid, 38, 2);
  perform pg_temp.t_preserve((v_j ->> 'batchId')::uuid);
  perform new_qc_inspect((v_j ->> 'batchId')::uuid, 'APPROVED', 4, 4, 4, 4, 3.6, '', '{"500 g":20}'::jsonb);
  perform pg_temp.t_set('batchB', v_j ->> 'batchId');
end $$;
reset role;

do $$
declare v_o text := 'ORD-T1'; v_item uuid; v_f uuid; n int; v_a record; v_code_a text; v_code_b text; v_rem int;
begin
  perform pg_temp.t_service();
  select batch_code into v_code_a from new_production_batches where id = pg_temp.t_get('batchA')::uuid;
  select batch_code into v_code_b from new_production_batches where id = pg_temp.t_get('batchB')::uuid;
  insert into customer_orders (id, user_id, order_number, invoice_number, idempotency_key, payment_method, payment_status, address, address_snapshot, delivery_slot_date, delivery_slot_window,
    date_label, expected_date, items, subtotal, total) values (v_o, '11111111-0000-4000-8000-000000000001', 'PP-T1', 'INV-T1', 'idem-t1', 'Cash on Delivery', 'UNPAID', 'addr', '{}'::jsonb,
    current_date + 1, 'morning', 'x', 'x', '[]'::jsonb, 0, 0);
  insert into new_manufacturer_order_fulfillments (order_id, order_number, manufacturer_id) values (v_o, 'PP-T1', '11111111-0000-4000-8000-000000000002') returning id into v_f;
  -- 25 jars of 500 g: batch A holds 10, batch B 20 -> FIFO takes 10 from A (older) then 15 from B
  insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
    values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 25, 249*25, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED') returning id into v_item;
  perform pg_temp.t_set('item', v_item::text);
  perform pg_temp.t_ok('FIFO: oldest approved batch is allocated first, then the next', (select jars from new_batch_allocations where order_item_id = v_item and batch_code = v_code_a) = 10
     and (select jars from new_batch_allocations where order_item_id = v_item and batch_code = v_code_b) = 15, '');
  perform pg_temp.t_ok('batch jars decrease and order item shows batch numbers', (select jars_remaining from new_finished_batch_stock where batch_code = v_code_a and size_label = '500 g') = 0
     and (select jars_remaining from new_finished_batch_stock where batch_code = v_code_b and size_label = '500 g') = 5
     and (select batch_number from order_items where id = v_item) like '%' || v_code_a || '%', '');
  perform pg_temp.t_ok('allocation records manufacture + expiry dates', (select bool_and(manufactured_on is not null and expiry_date is not null) from new_batch_allocations where order_item_id = v_item), '');
  begin
    insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
      values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 6, 249*6, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED');
    perform pg_temp.t_ok('cannot oversell beyond approved batch stock', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot oversell beyond approved batch stock', true, sqlerrm); end;
  perform pg_temp.t_ok('failed oversell leaves batch stock untouched', (select jars_remaining from new_finished_batch_stock where batch_code = v_code_b and size_label = '500 g') = 5, '');
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer can read allocations of their own order', (select count(*) from new_batch_allocations where order_id = v_o) = 2, '');
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker cannot read allocations', not exists (select 1 from new_batch_allocations), '');
  perform pg_temp.t_service();
  update order_items set stock_state = 'RELEASED' where id = v_item;
  perform pg_temp.t_ok('cancelling restores batch stock and marks allocations RESTORED', (select jars_remaining from new_finished_batch_stock where batch_code = v_code_a and size_label = '500 g') = 10
     and (select jars_remaining from new_finished_batch_stock where batch_code = v_code_b and size_label = '500 g') = 20
     and (select count(*) from new_batch_allocations where order_item_id = v_item and allocation_status = 'RESTORED') = 2, '');
  insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
    values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 4, 249*4, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED') returning id into v_item;
  update order_items set stock_state = 'FINALIZED' where id = v_item;
  perform pg_temp.t_ok('dispatch finalises allocations (DISPATCHED)', (select count(*) from new_batch_allocations where order_item_id = v_item and allocation_status = 'DISPATCHED') >= 1
     and (select jars_remaining from new_finished_batch_stock where batch_code = v_code_a and size_label = '500 g') = 6, '');

  -- recall + expiry
  perform pg_temp.t_as('2');
  v_rem := (select jars_remaining from new_finished_batch_stock where batch_code = v_code_b and size_label = '500 g');
  perform new_recall_batch(pg_temp.t_get('batchB')::uuid, 'Contamination suspected');
  perform pg_temp.t_ok('recall removes batch stock from sale', (select bool_and(status = 'RECALLED') from new_finished_batch_stock where batch_code = v_code_b), '');
  perform pg_temp.t_service();
  begin
    insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
      values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 8, 249*8, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED');
    perform pg_temp.t_ok('recalled batch is never allocated (food safety over FIFO)', false, 'ok');
  exception when others then perform pg_temp.t_ok('recalled batch is never allocated (food safety over FIFO)', true, sqlerrm); end;
  update new_finished_batch_stock set expiry_date = current_date - 1 where batch_code = v_code_a and size_label = '500 g';
  select new_expire_finished_stock() into n;
  perform pg_temp.t_ok('expiry job marks expired stock and removes it from inventory', n >= 1 and (select status = 'EXPIRED' from new_finished_batch_stock where batch_code = v_code_a and size_label = '500 g'), n::text);
  begin
    insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
      values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 1, 249, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED');
    perform pg_temp.t_ok('expired batch is never allocated', false, 'ok');
  exception when others then perform pg_temp.t_ok('expired batch is never allocated', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_recall_batch(pg_temp.t_get('batchA')::uuid, 'sabotage'); perform pg_temp.t_ok('attacker cannot recall another manufacturer batch', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot recall another manufacturer batch', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('coverage view shows approved recipe status for the owner', (select recipe_status from new_recipe_coverage where product_id = 'prod-avakaya') = 'APPROVED'
     and (select count(*) from new_recipe_coverage) = 56, (select count(*) from new_recipe_coverage)::text);
end $$;
reset role;

select count(*) filter (where ok) pass, count(*) filter (where not ok) fail,
       string_agg(case when not ok then name || ': ' || detail end, ' | ') failures from t_results;
rollback;
