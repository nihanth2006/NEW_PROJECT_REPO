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


-- Stage 1 tests: preservation/maturation records, finished-stock release gate, delivery workflow integrity (all rolled back).
do $$
declare v_recipe uuid; v_j jsonb; v_b uuid; v_b2 uuid; n int; st text; v_obs uuid; v_o text; v_f uuid; r jsonb; v_cust uuid := '11111111-0000-4000-8000-000000000001';
  v_mfg uuid := '11111111-0000-4000-8000-000000000002'; p new_batch_preservation%rowtype; v_snap uuid;
begin
  perform pg_temp.t_service();
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya', v_mfg);
  insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity) values (v_mfg,'Mango','mango',200);
  perform new_raw_ledger_post((select id from new_raw_material_lots where material_key='mango'), 'RECEIVED', 200, 'seed', 'm', 'x', null);
  perform pg_temp.t_as('2');
  v_recipe := new_recipe_save('prod-avakaya', 180, 3, 'Keep sealed and dry', '[{"materialName":"Mango","quantityPerKg":0.6}]'::jsonb);
  perform new_recipe_submit(v_recipe);
  perform pg_temp.t_as('4'); perform new_recipe_set_evidence(v_recipe, 'Fixture evidence: TEST-LR-001'); perform new_recipe_review(v_recipe, true);
  perform pg_temp.t_as('2');
  v_j := new_start_production('prod-avakaya', 50, 'Hall A', '', current_date);
  v_b := (v_j ->> 'batchId')::uuid; perform pg_temp.t_set('b', v_b::text);
  perform new_complete_production(v_b, 48, 2);

  -- ===== preservation record creation and linkage =====
  select * into p from new_batch_preservation where batch_id = v_b;
  perform pg_temp.t_ok('preservation record is created automatically with the batch', p.batch_id is not null and p.status = 'PRESERVING', coalesce(p.status, 'none'));
  select recipe_snapshot_id into v_snap from new_production_batches where id = v_b;
  perform pg_temp.t_ok('record is linked to the exact approved recipe snapshot and recipe', p.recipe_snapshot_id = v_snap and p.recipe_id = v_recipe, '');
  perform pg_temp.t_ok('preservation start date equals the production date', p.preservation_start_date = current_date, p.preservation_start_date::text);
  perform pg_temp.t_ok('requirements are copied from the snapshot only (shelf life 180, maturation 3, process notes)',
    p.requirements ->> 'processNotes' = 'Keep sealed and dry' and (p.requirements ->> 'shelfLifeDays')::int = 180 and (p.requirements ->> 'maturationDays')::int = 3, p.requirements::text);
  perform pg_temp.t_ok('batch status is MATURING while maturation is pending', (select status from new_production_batches where id = v_b) = 'MATURING', '');

  -- ===== authorization on writes =====
  perform pg_temp.t_as('5');
  begin perform new_preservation_add_observation(v_b, 'attacker note'); perform pg_temp.t_ok('non-owner cannot add an observation', false, 'ok');
  exception when others then perform pg_temp.t_ok('non-owner cannot add an observation', sqlstate = 'P0002', sqlerrm); end;
  begin perform new_preservation_complete(v_b, ''); perform pg_temp.t_ok('non-owner cannot complete maturation', false, 'ok');
  exception when others then perform pg_temp.t_ok('non-owner cannot complete maturation', sqlstate = 'P0002', sqlerrm); end;
  begin insert into new_batch_preservation_observations (batch_id, observer_user_id, observation) values (v_b, '11111111-0000-4000-8000-000000000005', 'direct'); perform pg_temp.t_ok('clients cannot insert observations directly', false, 'ok');
  exception when others then perform pg_temp.t_ok('clients cannot insert observations directly', sqlstate = '42501', sqlerrm); end;
  begin update new_batch_preservation set status = 'MATURATION_COMPLETE'; perform pg_temp.t_ok('clients cannot update preservation records directly', false, 'ok');
  exception when others then perform pg_temp.t_ok('clients cannot update preservation records directly', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_ok('unrelated user sees no preservation rows', (select count(*) from new_batch_preservation) = 0 and (select count(*) from new_batch_preservation_observations) = 0, '');
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer sees no preservation rows', (select count(*) from new_batch_preservation) = 0 and (select count(*) from new_batch_preservation_audit) = 0, '');
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('owner manufacturer sees its record', (select count(*) from new_batch_preservation where batch_id = v_b) = 1, '');
  perform pg_temp.t_as('4');
  perform pg_temp.t_ok('admin can read the record for oversight', (select count(*) from new_batch_preservation where batch_id = v_b) = 1, '');
  begin perform new_preservation_add_observation(v_b, 'admin entry'); perform pg_temp.t_ok('admin cannot enter manufacturer data', false, 'ok');
  exception when others then perform pg_temp.t_ok('admin cannot enter manufacturer data', sqlstate = 'P0002', sqlerrm); end;

  -- ===== observation validation =====
  perform pg_temp.t_as('2');
  begin perform new_preservation_add_observation(v_b, 'ok', current_date); perform pg_temp.t_ok('observation text must be meaningful', false, 'ok');
  exception when others then perform pg_temp.t_ok('observation text must be meaningful', sqlstate = '23514', sqlerrm); end;
  begin perform new_preservation_add_observation(v_b, 'Checked jars', current_date + 1); perform pg_temp.t_ok('future-dated observation rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('future-dated observation rejected', sqlstate = '22023', sqlerrm); end;
  begin perform new_preservation_add_observation(v_b, 'Checked jars', current_date - 5); perform pg_temp.t_ok('observation before preservation start rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('observation before preservation start rejected', sqlstate = '22023', sqlerrm); end;
  begin perform new_preservation_add_observation(v_b, 'Checked jars', current_date, 500); perform pg_temp.t_ok('implausible temperature rejected (no silent clamp)', false, 'ok');
  exception when others then perform pg_temp.t_ok('implausible temperature rejected (no silent clamp)', sqlstate = '23514', sqlerrm); end;

  -- ===== completion rules =====
  begin perform new_preservation_complete(v_b, ''); perform pg_temp.t_ok('cannot complete before the maturation date', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot complete before the maturation date', sqlstate = 'P0001' and sqlerrm like 'Maturation is not complete%', sqlerrm); end;
  perform pg_temp.t_service();
  update new_production_batches set production_date = current_date - 5, eligible_date = current_date - 2 where id = v_b;
  perform pg_temp.t_as('2');
  begin perform new_preservation_complete(v_b, ''); perform pg_temp.t_ok('cannot complete without any observation', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot complete without any observation', sqlstate = 'P0001' and sqlerrm like 'Record at least one%', sqlerrm); end;
  v_obs := new_preservation_add_observation(v_b, 'Day 3 check: brine level fine, no mould', current_date, 26.5, null, 3.8, true);
  perform pg_temp.t_ok('owner records an observation (temperature entered by the user, not defaulted)', v_obs is not null and (select temperature_c = 26.5 and humidity_pct is null from new_batch_preservation_observations where id = v_obs), '');
  perform pg_temp.t_ok('unset measurements stay NULL (never zero)', (select humidity_pct is null from new_batch_preservation_observations where id = v_obs), '');

  -- ===== release gate: QC approval cannot create finished stock before completion =====
  select status into st from new_batch_ready_for_qc(v_b);
  perform pg_temp.t_ok('batch can enter QC after the maturation date', st = 'QC_PENDING', st);
  begin perform new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.6, '', '{"500 g":20}'::jsonb); perform pg_temp.t_ok('finished stock release blocked until the preservation record is completed', false, 'ok');
  exception when others then perform pg_temp.t_ok('finished stock release blocked until the preservation record is completed', sqlstate = 'P0001' and sqlerrm like 'Finished stock cannot be released%', sqlerrm); end;
  perform pg_temp.t_ok('blocked approval left no stock, no inspection and the batch still QC_PENDING',
    not exists (select 1 from new_finished_batch_stock where batch_id = v_b) and not exists (select 1 from new_quality_inspections where batch_id = v_b)
    and (select status from new_production_batches where id = v_b) = 'QC_PENDING', '');

  r := new_preservation_complete(v_b, 'Maturation finished, jars sealed');
  perform pg_temp.t_ok('owner completes maturation', r ->> 'status' = 'MATURATION_COMPLETE' and (select completed_by = v_mfg and completed_on = current_date from new_batch_preservation where batch_id = v_b), r::text);

  -- ===== immutability after completion =====
  begin perform new_preservation_add_observation(v_b, 'late entry after completion'); perform pg_temp.t_ok('no observations after completion', false, 'ok');
  exception when others then perform pg_temp.t_ok('no observations after completion', sqlstate = 'P0001', sqlerrm); end;
  begin perform new_preservation_complete(v_b, ''); perform pg_temp.t_ok('cannot complete twice', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot complete twice', sqlstate = 'P0001', sqlerrm); end;
  perform pg_temp.t_service();
  begin update new_batch_preservation set completion_notes = 'edited' where batch_id = v_b; perform pg_temp.t_ok('completed record cannot be edited even by privileged roles', false, 'ok');
  exception when others then perform pg_temp.t_ok('completed record cannot be edited even by privileged roles', sqlstate = '42501', sqlerrm); end;
  begin delete from new_batch_preservation where batch_id = v_b; perform pg_temp.t_ok('preservation records cannot be deleted', false, 'ok');
  exception when others then perform pg_temp.t_ok('preservation records cannot be deleted', sqlstate = '42501', sqlerrm); end;
  begin update new_batch_preservation_observations set observation = 'tampered'; perform pg_temp.t_ok('observations are immutable', false, 'ok');
  exception when others then perform pg_temp.t_ok('observations are immutable', sqlstate = '42501', sqlerrm); end;
  begin delete from new_batch_preservation_observations; perform pg_temp.t_ok('observations cannot be deleted', false, 'ok');
  exception when others then perform pg_temp.t_ok('observations cannot be deleted', sqlstate = '42501', sqlerrm); end;
  begin update new_batch_preservation_audit set event = 'x'; perform pg_temp.t_ok('audit rows are immutable', false, 'ok');
  exception when others then perform pg_temp.t_ok('audit rows are immutable', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_ok('audit trail has CREATED, OBSERVATION and COMPLETED', (select array_agg(event order by created_at, event) from new_batch_preservation_audit where batch_id = v_b) @> array['CREATED','OBSERVATION','COMPLETED'], (select string_agg(event, ',') from new_batch_preservation_audit where batch_id = v_b));

  -- ===== QC approval after completion releases stock =====
  perform pg_temp.t_as('2');
  r := new_qc_inspect(v_b, 'APPROVED', 4, 4, 4, 4, 3.6, 'Good', '{"500 g":20}'::jsonb);
  perform pg_temp.t_ok('after completion QC approval releases finished stock', r ->> 'batchStatus' = 'QC_APPROVED' and (select count(*) from new_finished_batch_stock where batch_id = v_b) = 1, r::text);

  -- ===== QC rejection path never needs / creates stock =====
  v_j := new_start_production('prod-avakaya', 20, 'Hall A', '', current_date); v_b2 := (v_j ->> 'batchId')::uuid;
  perform new_complete_production(v_b2, 19, 1);
  perform pg_temp.t_service(); update new_production_batches set production_date = current_date - 5, eligible_date = current_date - 2 where id = v_b2; perform pg_temp.t_as('2');
  perform new_batch_ready_for_qc(v_b2);
  r := new_qc_inspect(v_b2, 'REJECTED', 2, 3, 3, 3, 4.9, 'Mould on surface', null);
  perform pg_temp.t_ok('QC rejection works and releases nothing', r ->> 'batchStatus' = 'QC_REJECTED' and not exists (select 1 from new_finished_batch_stock where batch_id = v_b2), r::text);
  perform pg_temp.t_ok('every batch has its own preservation record', (select count(*) from new_batch_preservation) = 2, '');

  -- ===== delivery workflow (customer order -> manufacturer fulfilment) =====
  perform pg_temp.t_service();
  v_o := 'ORD-S1-1';
  insert into customer_orders (id, user_id, order_number, invoice_number, idempotency_key, payment_method, payment_status, address, address_snapshot, delivery_slot_date, delivery_slot_window, date_label, expected_date, items, subtotal, total)
    values (v_o, v_cust, 'PP-S1-1', 'INV-S1-1', 'idem-s1-1', 'Cash on Delivery', 'UNPAID', 'a', '{}'::jsonb, current_date + 1, 'morning', 'x', 'x', '[]'::jsonb, 0, 0);
  insert into new_manufacturer_order_fulfillments (order_id, order_number, manufacturer_id, visible_to_manufacturer) values (v_o, 'PP-S1-1', v_mfg, true) returning id into v_f;
  insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state)
    values (v_o, v_f, 'prod-avakaya', '500 g', 'Avakaya', 249, 1, 249, 500, v_mfg, 'RESERVED');
  perform pg_temp.t_set('f', v_f::text);

  perform pg_temp.t_as('5');
  begin perform new_update_fulfillment_status(v_f, 'CONFIRMED', '{}'::jsonb); perform pg_temp.t_ok('unrelated user cannot change delivery status', false, 'ok');
  exception when others then perform pg_temp.t_ok('unrelated user cannot change delivery status', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('1');
  begin perform new_update_fulfillment_status(v_f, 'CONFIRMED', '{}'::jsonb); perform pg_temp.t_ok('customer cannot advance their own delivery status', false, 'ok');
  exception when others then perform pg_temp.t_ok('customer cannot advance their own delivery status', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_update_fulfillment_status(v_f, 'DISPATCHED', '{"courierPartner":"X"}'::jsonb); perform pg_temp.t_ok('cannot skip from NEW_ORDER to DISPATCHED', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot skip from NEW_ORDER to DISPATCHED', sqlstate = 'P0001' and sqlerrm like 'Invalid status transition%', sqlerrm); end;
  perform new_update_fulfillment_status(v_f, 'CONFIRMED', '{}'::jsonb);
  perform new_update_fulfillment_status(v_f, 'PREPARING', '{}'::jsonb);
  begin perform new_update_fulfillment_status(v_f, 'PREPARING', '{}'::jsonb); perform pg_temp.t_ok('repeating the same status is rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('repeating the same status is rejected', sqlstate = 'P0001', sqlerrm); end;
  perform new_update_fulfillment_status(v_f, 'READY_FOR_DISPATCH', '{}'::jsonb);
  begin perform new_update_fulfillment_status(v_f, 'DISPATCHED', '{}'::jsonb); perform pg_temp.t_ok('dispatch requires courier / shipment details', false, 'ok');
  exception when others then perform pg_temp.t_ok('dispatch requires courier / shipment details', sqlstate = '22023', sqlerrm); end;
  perform new_update_fulfillment_status(v_f, 'DISPATCHED', '{"courierPartner":"TEST Courier","trackingId":"TRK-S1-1","dispatchNotes":"Packed in 2 cartons"}'::jsonb);
  perform pg_temp.t_ok('shipment and tracking information stored', (select courier_partner = 'TEST Courier' and tracking_id = 'TRK-S1-1' and dispatch_notes = 'Packed in 2 cartons' and dispatched_at is not null from new_manufacturer_order_fulfillments where id = v_f), '');
  perform new_update_fulfillment_status(v_f, 'IN_TRANSIT', '{}'::jsonb);
  begin perform new_update_fulfillment_status(v_f, 'DELIVERED', '{}'::jsonb); perform pg_temp.t_ok('delivery requires a confirmation source', false, 'ok');
  exception when others then perform pg_temp.t_ok('delivery requires a confirmation source', sqlstate = '22023', sqlerrm); end;
  perform new_update_fulfillment_status(v_f, 'DELIVERED', '{"deliveryConfirmationSource":"COURIER_CONFIRMED","deliveryProofNote":"Signed by recipient"}'::jsonb);
  begin perform new_update_fulfillment_status(v_f, 'IN_TRANSIT', '{}'::jsonb); perform pg_temp.t_ok('a delivered order cannot go back to transit', false, 'ok');
  exception when others then perform pg_temp.t_ok('a delivered order cannot go back to transit', sqlstate = 'P0001', sqlerrm); end;
  perform pg_temp.t_ok('every transition wrote an immutable history row (6)', (select count(*) from new_order_status_history where fulfillment_id = v_f) = 6
     and (select count(*) from new_order_status_history where fulfillment_id = v_f and actor_role = 'manufacturer') = 6, (select string_agg(to_status, '>' order by created_at) from new_order_status_history where fulfillment_id = v_f));
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer received a notification for dispatch (visible to the customer only)', exists (select 1 from notifications where user_id = v_cust and order_id = v_o and body like 'Shipped via TEST Courier%'), '');
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('other users cannot read that notification', not exists (select 1 from notifications where order_id = v_o), '');

  -- visibility
  perform pg_temp.t_as('1');
  perform pg_temp.t_ok('customer sees authoritative status and history of their own order', (select fulfillment_status from new_manufacturer_order_fulfillments where id = v_f) = 'DELIVERED' and (select count(*) from new_order_status_history where fulfillment_id = v_f) = 6, '');
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('another customer sees no fulfilment or history of that order', (select count(*) from new_manufacturer_order_fulfillments where id = v_f) = 0 and (select count(*) from new_order_status_history where fulfillment_id = v_f) = 0, '');
  perform pg_temp.t_as('4');
  perform pg_temp.t_ok('admin can oversee the delivery', (select count(*) from new_manufacturer_order_fulfillments where id = v_f) = 1, '');
  perform pg_temp.t_as('2');
  begin insert into new_order_status_history (order_id, fulfillment_id, to_status, actor_role) values (v_o, v_f, 'DELIVERED', 'manufacturer'); perform pg_temp.t_ok('clients cannot write history rows directly', false, 'ok');
  exception when others then perform pg_temp.t_ok('clients cannot write history rows directly', sqlstate = '42501', sqlerrm); end;

  -- history immutability for privileged roles
  perform pg_temp.t_service();
  begin update new_order_status_history set to_status = 'CONFIRMED' where fulfillment_id = v_f; perform pg_temp.t_ok('status history cannot be updated', false, 'ok');
  exception when others then perform pg_temp.t_ok('status history cannot be updated', sqlstate = '42501', sqlerrm); end;
  begin delete from new_order_status_history where fulfillment_id = v_f; perform pg_temp.t_ok('status history cannot be deleted', false, 'ok');
  exception when others then perform pg_temp.t_ok('status history cannot be deleted', sqlstate = '42501', sqlerrm); end;
  begin truncate new_order_status_history; perform pg_temp.t_ok('status history cannot be truncated', false, 'ok');
  exception when others then perform pg_temp.t_ok('status history cannot be truncated', sqlstate = '42501', sqlerrm); end;
end $$;
reset role;

select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail,
       string_agg(name || ' :: ' || left(detail, 160), E'\n') filter (where not ok) as failures from t_results;
rollback;
