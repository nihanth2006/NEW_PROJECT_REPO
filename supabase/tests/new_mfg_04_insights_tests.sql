-- PicklePro Manufacturer Module — notebook / sales verification / MRP / cost / outlets / taste intelligence / dashboard tests (rolled back).
-- Requires new_mfg_01..04 + customer module. Users: 0001 customer, 0002 approved manufacturer, 0003 supplier, 0004 admin, 0005 attacker.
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
declare v_recipe uuid; v_j jsonb; v_b uuid; v_sid uuid; r jsonb; n int; v_id uuid; v_lotsalt uuid; v_o text; v_f uuid; v_item uuid; v_cust uuid := '11111111-0000-4000-8000-000000000001'; i int; v_doc uuid; v_oo jsonb; v_order uuid; v_inv int;
begin
  perform pg_temp.t_service();
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya','11111111-0000-4000-8000-000000000002');
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity, unit_cost) values ('11111111-0000-4000-8000-000000000002','Mango','mango',100,100);
  perform new_raw_ledger_post((select id from new_raw_material_lots where material_key='mango'), 'RECEIVED', 100, 'seed', 'm', 'x', null);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity, unit_cost) values ('11111111-0000-4000-8000-000000000002','Chilli Powder','chilli powder',50,200);
  perform new_raw_ledger_post((select id from new_raw_material_lots where material_key='chilli powder'), 'RECEIVED', 50, 'seed', 'c', 'x', null);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity) values ('11111111-0000-4000-8000-000000000002','Salt','salt',30) returning id into v_lotsalt;
  perform new_raw_ledger_post(v_lotsalt, 'RECEIVED', 30, 'seed', 's', 'x', null);
  perform pg_temp.t_as('2');
  v_recipe := new_recipe_save('prod-avakaya', 180, 0, '', '[{"materialName":"Mango","quantityPerKg":0.6},{"materialName":"Chilli Powder","quantityPerKg":0.1},{"materialName":"Salt","quantityPerKg":0.05}]'::jsonb);
  perform new_recipe_submit(v_recipe);
  perform pg_temp.t_as('4'); perform new_recipe_set_evidence(v_recipe, 'Fixture evidence: lab report TEST-LR-001'); perform new_recipe_review(v_recipe, true);
  perform pg_temp.t_as('2');
  v_j := new_start_production('prod-avakaya', 50, 'Hall A', '', current_date);
  v_b := (v_j ->> 'batchId')::uuid; perform pg_temp.t_set('batch', v_b::text);
  perform new_complete_production(v_b, 48, 2);
  perform pg_temp.t_preserve(v_b);
  perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.6, '', '{"500 g":40}'::jsonb);

  -- notebook inputs
  begin perform new_notebook_session_create('WHATSAPP', 'x', 1); perform pg_temp.t_ok('only three notebook inputs are accepted', false, 'ok');
  exception when others then perform pg_temp.t_ok('only three notebook inputs are accepted', true, sqlerrm); end;
  perform new_notebook_session_create('CAMERA', 'cam.jpg', 1);
  perform new_notebook_session_create('PDF', 'ledger.pdf', 4, '11111111-0000-4000-8000-000000000002/ledger.pdf');
  v_sid := new_notebook_session_create('IMAGE_UPLOAD', 'page.png', 1);
  perform pg_temp.t_ok('image upload, camera and PDF sessions can be created', (select count(distinct source_type) from new_notebook_sessions) = 3, '');
  begin perform new_notebook_session_create('PDF', 'x.pdf', 1, '11111111-0000-4000-8000-000000000005/x.pdf'); perform pg_temp.t_ok('notebook storage path must be in own folder', false, 'ok');
  exception when others then perform pg_temp.t_ok('notebook storage path must be in own folder', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_notebook_session_create('CAMERA', 'x', 1); perform pg_temp.t_ok('non-manufacturer cannot digitise', false, 'ok');
  exception when others then perform pg_temp.t_ok('non-manufacturer cannot digitise', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  r := new_sales_import(v_sid, '[
    {"serialNo":"1","date":"2026-01-05","productName":"Avakaya","quantity":10,"unit":"kg","unitPrice":300,"totalAmount":3000,"customerName":"Ravi","confidence":"High"},
    {"serialNo":"2","date":"2026-01-06","productName":"Magaya","quantity":5,"unitPrice":250,"totalAmount":1250,"confidence":"Low","fieldConfidence":{"quantity":"Low"}},
    {"serialNo":"3","date":"","productName":"Avakaya","quantity":2,"unitPrice":300,"totalAmount":600,"confidence":"High"},
    {"serialNo":"4","date":"2026-02-02","productName":"Avakaya","quantity":4,"unitPrice":300,"totalAmount":2000,"confidence":"High"},
    {"serialNo":"5","date":"2026-02-03","productName":"","quantity":4,"unitPrice":300,"totalAmount":1200}]'::jsonb);
  perform pg_temp.t_ok('import stores rows, flags doubtful ones and rejects unusable ones', (r ->> 'inserted')::int = 4 and (r ->> 'needsReview')::int = 3 and (r ->> 'rejected')::int = 1, r::text);
  r := new_sales_import(v_sid, '[{"serialNo":"1","date":"2026-01-05","productName":"Avakaya","quantity":10,"unit":"kg","unitPrice":300,"totalAmount":3000,"customerName":"Ravi","confidence":"High"}]'::jsonb);
  perform pg_temp.t_ok('re-importing the same row is de-duplicated', (r ->> 'duplicates')::int = 1 and (r ->> 'inserted')::int = 0, r::text);
  perform pg_temp.t_ok('unverified rows never reach forecasting data', not exists (select 1 from new_sales_monthly), '');
  begin perform new_sales_verify(array(select id from new_sales_records where serial_no = '2')); perform pg_temp.t_ok('flagged rows need explicit confirmation', false, 'ok');
  exception when others then perform pg_temp.t_ok('flagged rows need explicit confirmation', true, sqlerrm); end;
  begin perform new_sales_verify(array(select id from new_sales_records where serial_no = '3'), true); perform pg_temp.t_ok('a row without a date cannot be verified', false, 'ok');
  exception when others then perform pg_temp.t_ok('a row without a date cannot be verified', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker sees no sales records and verifies nothing', not exists (select 1 from new_sales_records) and new_sales_verify(array(select id from new_sales_records), true) = 0, '');
  begin insert into new_sales_records (manufacturer_user_id, product_name, quantity, dedupe_key) values (auth.uid(), 'x', 1, 'k'); perform pg_temp.t_ok('clients cannot insert sales rows directly', false, 'ok');
  exception when others then perform pg_temp.t_ok('clients cannot insert sales rows directly', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  n := new_sales_verify(array(select id from new_sales_records where serial_no in ('1')));
  perform pg_temp.t_ok('clean row verifies', n = 1, n::text);
  perform pg_temp.t_ok('verified rows appear in monthly data', exists (select 1 from new_sales_monthly where month_key = '2026-01' and quantity = 10), '');
  begin perform new_sales_update((select id from new_sales_records where serial_no = '1'), current_date, 'Avakaya', 99, 'kg', 1, 99, '', ''); perform pg_temp.t_ok('verified record cannot be edited', false, 'ok');
  exception when others then perform pg_temp.t_ok('verified record cannot be edited', true, sqlerrm); end;
  perform new_sales_update((select id from new_sales_records where serial_no = '4'), '2026-02-02', 'Avakaya', 4, 'kg', 300, 1200, 'Sita', '');
  perform pg_temp.t_ok('editing a pending row clears a fixed amount mismatch', not (select needs_review from new_sales_records where serial_no = '4'), '');
  r := new_forecast_readiness(3);
  perform pg_temp.t_ok('forecast clearly reports insufficient history', (r -> 0 ->> 'sufficient')::boolean = false and (r -> 0 ->> 'message') like 'Insufficient historical data%', r::text);

  -- MRP
  r := new_mrp_plan('[{"productId":"prod-avakaya","plannedKg":20}]'::jsonb);
  perform pg_temp.t_ok('MRP covers a small plan from usable stock', (r ->> 'allCovered')::boolean, r::text);
  r := new_mrp_plan('[{"productId":"prod-avakaya","plannedKg":500},{"productId":"prod-magaya","plannedKg":10}]'::jsonb);
  perform pg_temp.t_ok('MRP reports shortfalls and products without an approved recipe', not (r ->> 'allCovered')::boolean and jsonb_array_length(r -> 'productsWithoutApprovedRecipe') = 1
     and (select (l ->> 'shortfall')::numeric from jsonb_array_elements(r -> 'materials') l where l ->> 'materialKey' = 'mango') > 0, r::text);

  -- Cost: never invents the missing salt price
  r := new_cost_calculate(v_b, '[{"label":"Labour","amount":500}]'::jsonb, 150, false);
  perform pg_temp.t_ok('missing material price blocks COGS/margin instead of inventing one', not (r ->> 'materialCostComplete')::boolean and r -> 'cogsTotal' = 'null'::jsonb and r -> 'grossMarginPct' = 'null'::jsonb and (r ->> 'warning') is not null, r::text);
  perform pg_temp.t_service();
  update new_raw_material_lots set unit_cost = 20 where id = v_lotsalt;
  update new_batch_lot_consumption set unit_cost = 20 where lot_id = v_lotsalt;
  perform pg_temp.t_as('2');
  r := new_cost_calculate(v_b, '[{"label":"Labour","amount":500}]'::jsonb, 150, true);
  perform pg_temp.t_ok('COGS = materials + expenses; per kg uses produced kg', (r ->> 'materialCost')::numeric = 4050 and (r ->> 'cogsTotal')::numeric = 4550 and (r ->> 'cogsPerKg')::numeric = 94.79, r::text);
  perform pg_temp.t_ok('Gross margin % = (SP - COGS)/SP x 100', (r ->> 'grossMarginPct')::numeric = 36.81, r ->> 'grossMarginPct');
  perform pg_temp.t_ok('statement is saved', (select count(*) from new_batch_cost_statements where batch_id = v_b) = 1, '');
  r := new_cost_calculate(v_b, '[]'::jsonb, 0, false);
  perform pg_temp.t_ok('no selling price -> no margin', r -> 'grossMarginPct' = 'null'::jsonb, '');
  begin perform new_cost_calculate(v_b, '[{"label":"x","amount":-5}]'::jsonb, 100, false); perform pg_temp.t_ok('negative expenses rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('negative expenses rejected', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_cost_calculate(v_b, '[]'::jsonb, 100, false); perform pg_temp.t_ok('attacker cannot cost another manufacturer batch', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot cost another manufacturer batch', true, sqlerrm); end;

  -- Outlets share the QC-approved pool
  perform pg_temp.t_as('2');
  v_id := new_outlet_save(null, 'Guntur Main Outlet', 'Raju', '9000000001', 'Brodipet', 'Guntur');
  v_oo := new_outlet_order_create(v_id, 'prod-avakaya', '500 g', 10, 230);
  perform pg_temp.t_ok('outlet order allocates from batch stock and reduces customer-visible inventory', (select jars_remaining from new_finished_batch_stock where batch_id = v_b) = 30
     and (select available_jars from new_product_inventory where product_id = 'prod-avakaya' and size_label = '500 g') = 30, v_oo::text);
  begin perform new_outlet_order_create(v_id, 'prod-avakaya', '500 g', 100, 230); perform pg_temp.t_ok('outlet cannot over-allocate', false, 'ok');
  exception when others then perform pg_temp.t_ok('outlet cannot over-allocate', (select jars_remaining from new_finished_batch_stock where batch_id = v_b) = 30, sqlerrm); end;
  v_order := (v_oo ->> 'outletOrderId')::uuid;
  begin perform new_outlet_order_status(v_order, 'DELIVERED'); perform pg_temp.t_ok('outlet order cannot skip dispatch', false, 'ok');
  exception when others then perform pg_temp.t_ok('outlet order cannot skip dispatch', true, sqlerrm); end;
  perform new_outlet_order_status(v_order, 'CANCELLED');
  perform pg_temp.t_ok('cancelled outlet order restores batch and inventory stock', (select jars_remaining from new_finished_batch_stock where batch_id = v_b) = 40
     and (select available_jars from new_product_inventory where product_id = 'prod-avakaya' and size_label = '500 g') = 40, '');
  v_oo := new_outlet_order_create(v_id, 'prod-avakaya', '500 g', 10, 230);
  v_order := (v_oo ->> 'outletOrderId')::uuid;
  perform new_outlet_order_status(v_order, 'DISPATCHED');
  begin perform new_outlet_order_status(v_order, 'CANCELLED'); perform pg_temp.t_ok('dispatched outlet order cannot be cancelled', false, 'ok');
  exception when others then perform pg_temp.t_ok('dispatched outlet order cannot be cancelled', true, sqlerrm); end;
  perform new_outlet_order_status(v_order, 'DELIVERED');
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customers cannot see outlets or outlet orders', not exists (select 1 from new_outlets) and not exists (select 1 from new_outlet_orders), '');
  perform pg_temp.t_as('5');
  begin perform new_outlet_order_create(v_id, 'prod-avakaya', '500 g', 1, 1); perform pg_temp.t_ok('attacker cannot order for another outlet', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot order for another outlet', true, sqlerrm); end;

  -- customer order after outlet: pool is shared (30 left)
  perform pg_temp.t_service();
  for i in 1..3 loop
    v_o := 'ORD-T4-' || i;
    insert into customer_orders (id, user_id, order_number, invoice_number, idempotency_key, payment_method, payment_status, address, address_snapshot, delivery_slot_date, delivery_slot_window, date_label, expected_date, items, subtotal, total)
      values (v_o, v_cust, 'PP-T4-' || i, 'INV-T4-' || i, 'idem-t4-' || i, 'Cash on Delivery', 'UNPAID', 'a', '{}'::jsonb, current_date + 1, 'morning', 'x', 'x', '[]'::jsonb, 0, 0);
    insert into new_manufacturer_order_fulfillments (order_id, order_number, manufacturer_id) values (v_o, 'PP-T4-' || i, '11111111-0000-4000-8000-000000000002') returning id into v_f;
    insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
      values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 1, 249, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED');
    insert into new_taste_feedback (customer_id, order_id, fulfillment_id, manufacturer_id, product_id, product_name, spice_feedback, sourness_feedback, saltiness_feedback, oil_feedback, overall_rating, would_buy_again, additional_issues)
      values (v_cust, v_o, v_f, '11111111-0000-4000-8000-000000000002', 'prod-avakaya', 'Avakaya', 'Too spicy', 'Just right', 'Too salty', 'Just right', case i when 1 then 2 when 2 then 2 else 3 end, 'No', array['Too much salt flavour']);
  end loop;
  begin
    insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
      values ('ORD-T4-1', (select id from new_manufacturer_order_fulfillments where order_id = 'ORD-T4-1'), 'prod-avakaya', '500 g', 'Avakaya', 249, 28, 249*28, 500, '11111111-0000-4000-8000-000000000002', 'RESERVED');
    perform pg_temp.t_ok('customer order cannot take jars already given to an outlet', false, 'ok');
  exception when others then perform pg_temp.t_ok('customer order cannot take jars already given to an outlet', true, sqlerrm); end;

  -- taste intelligence
  perform pg_temp.t_as('2');
  r := new_taste_intelligence(180, 3);
  perform pg_temp.t_ok('taste complaints are linked to the production batch', (r ->> 'totalFeedback')::int >= 3 and (r ->> 'linkedToBatch')::int = 3
     and (r -> 'byBatch' -> 0 ->> 'batchCode') = (select batch_code from new_production_batches where id = v_b), r::text);
  perform pg_temp.t_ok('batch with repeated low ratings is flagged for attention', (r -> 'byBatch' -> 0 ->> 'needsAttention')::boolean and (r -> 'issueCounts' ->> 'Too much salt flavour')::int = 3, r::text);
  r := new_taste_intelligence(180, 10);
  perform pg_temp.t_ok('too little feedback is reported as insufficient data', not (r ->> 'sufficientData')::boolean and (r ->> 'message') like 'Insufficient feedback%', r::text);
  perform pg_temp.t_as('5');
  begin perform new_taste_intelligence(); perform pg_temp.t_ok('non-manufacturer has no taste analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('non-manufacturer has no taste analytics', true, sqlerrm); end;

  -- dashboard + document alerts
  perform pg_temp.t_service();
  insert into manufacturer_documents (manufacturer_id, doc_type, file_name, mime_type, file_size_bytes, storage_path) values ('11111111-0000-4000-8000-000000000002', 'fssai_certificate', 'f.pdf', 'application/pdf', 1000, 'doc-test-path-1') returning id into v_doc;
  perform pg_temp.t_as('2');
  begin perform new_document_set_expiry(v_doc, current_date + 5); perform pg_temp.t_ok('manufacturer cannot set own document expiry', false, 'ok');
  exception when others then perform pg_temp.t_ok('manufacturer cannot set own document expiry', true, sqlerrm); end;
  perform pg_temp.t_as('4');
  perform new_document_set_expiry(v_doc, current_date + 5);
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('expiring document appears in alerts', (select alert from new_document_alerts where id = v_doc) = 'EXPIRING_SOON', '');
  r := new_manufacturer_dashboard();
  perform pg_temp.t_ok('dashboard aggregates live data (batches, sellable jars, documents, pending sales)', (r -> 'batches' ->> 'QC_APPROVED')::int = 1 and (r ->> 'sellableJars')::int = 27 and (r ->> 'documentAlerts')::int = 1
     and (r ->> 'salesPendingVerification')::int >= 1, r::text);
  r := new_manufacturer_report(current_date - 30, current_date + 1);
  perform pg_temp.t_ok('report aggregates real production, QC, outlet and stock figures',
    (r -> 'production' ->> 'batches')::int = 1 and (r -> 'production' ->> 'producedKg')::numeric = 48 and (r -> 'production' ->> 'wastageKg')::numeric = 2
    and (r -> 'quality' ->> 'approved')::int = 1 and (r -> 'outlets' ->> 'orders')::int = 1 and (r -> 'outlets' ->> 'jars')::int = 10
    and (r -> 'stock' ->> 'sellableJars')::int = 27 and (r -> 'cost' -> 0 ->> 'cogsTotal')::numeric = 4550, r::text);
  begin perform new_manufacturer_report(current_date, current_date - 1); perform pg_temp.t_ok('report rejects a reversed date range', false, 'ok');
  exception when others then perform pg_temp.t_ok('report rejects a reversed date range', true, sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_manufacturer_dashboard(); perform pg_temp.t_ok('dashboard is manufacturer-only', false, 'ok');
  exception when others then perform pg_temp.t_ok('dashboard is manufacturer-only', true, sqlerrm); end;
  begin perform new_manufacturer_report(current_date - 1, current_date); perform pg_temp.t_ok('report is manufacturer-only', false, 'ok');
  exception when others then perform pg_temp.t_ok('report is manufacturer-only', true, sqlerrm); end;
end $$;
reset role;

select count(*) filter (where ok) pass, count(*) filter (where not ok) fail,
       string_agg(case when not ok then name || ': ' || detail end, ' | ') failures from t_results;
rollback;
