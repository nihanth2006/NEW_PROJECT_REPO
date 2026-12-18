-- PicklePro Manufacturer Module — receiving / raw lots / ledger security + integrity tests (rolled back).
-- Requires new_mfg_01 + new_mfg_02. Fixture users: 0002 approved manufacturer, 0003 approved supplier, 0005 attacker.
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

-- ------------------------------------------------------------- listings

do $$
declare v_po uuid; v_po2 uuid; v_j jsonb; n numeric; v_lot uuid; st text;
begin
  perform pg_temp.t_service();
  insert into new_purchase_orders (manufacturer_user_id, supplier_user_id, manufacturer_name, supplier_name, material_name, quantity, unit,
    price_per_unit, total_amount, status, payment_status)
  values ('11111111-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000003','Test Pickles Pvt','Test FPO','Guntur Red Chilli',100,'kg',200,20000,'DISPATCHED','PAID')
  returning id into v_po;
  insert into new_purchase_orders (manufacturer_user_id, supplier_user_id, manufacturer_name, supplier_name, material_name, quantity, unit,
    price_per_unit, total_amount, status, payment_status)
  values ('11111111-0000-4000-8000-000000000002','11111111-0000-4000-8000-000000000003','Test Pickles Pvt','Test FPO','Mustard',50,'kg',90,4500,'CONFIRMED','PAID')
  returning id into v_po2;
  perform pg_temp.t_set('po', v_po::text);

  perform pg_temp.t_as('5');
  begin perform new_receive_material(v_po, 10, 0); perform pg_temp.t_ok('attacker cannot receive against another PO', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot receive against another PO', true, sqlerrm); end;
  perform pg_temp.t_as('3');
  begin perform new_receive_material(v_po, 10, 0); perform pg_temp.t_ok('supplier cannot receive their own delivery', false, 'ok');
  exception when others then perform pg_temp.t_ok('supplier cannot receive their own delivery', true, sqlerrm); end;

  perform pg_temp.t_as('2');
  begin perform new_receive_material(v_po2, 10, 0); perform pg_temp.t_ok('cannot receive before supplier dispatches', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot receive before supplier dispatches', true, sqlerrm); end;
  begin perform new_receive_material(v_po, 50, 10, ''); perform pg_temp.t_ok('rejection requires a reason', false, 'ok');
  exception when others then perform pg_temp.t_ok('rejection requires a reason', true, sqlerrm); end;
  begin perform new_receive_material(v_po, 10, 0, null, '', null, null, '', '', array['11111111-0000-4000-8000-000000000005/x.jpg']);
    perform pg_temp.t_ok('photo path in another folder rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('photo path in another folder rejected', true, sqlerrm); end;
  begin perform new_receive_material(v_po, 101, 0); perform pg_temp.t_ok('cannot accept more than ordered', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot accept more than ordered', true, sqlerrm); end;
  begin perform new_receive_material(v_po, 0, 0); perform pg_temp.t_ok('zero delivery rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('zero delivery rejected', true, sqlerrm); end;

  v_j := new_receive_material(v_po, 60, 10, 'Moisture too high on 10 kg', 'Grade A', 'SUP-B-77', null, 'Cold room 1', 'Truck AP07', array['11111111-0000-4000-8000-000000000002/p1.jpg']);
  v_lot := (v_j ->> 'lotId')::uuid; perform pg_temp.t_set('lot', v_lot::text);
  select status into st from new_purchase_orders where id = v_po;
  perform pg_temp.t_ok('partial delivery -> PARTIALLY_RECEIVED (never auto RECEIVED)', st = 'PARTIALLY_RECEIVED' and v_j ->> 'poStatus' = 'PARTIALLY_RECEIVED', st);
  select on_hand_quantity into n from new_raw_material_lots where id = v_lot;
  perform pg_temp.t_ok('only accepted quantity enters stock (60 of 70 delivered)', n = 60, n::text);
  perform pg_temp.t_ok('PO tracks received/accepted/rejected', (select received_quantity = 70 and accepted_quantity = 60 and rejected_quantity = 10 from new_purchase_orders where id = v_po), '');
  perform pg_temp.t_ok('lot traceable to receipt, PO and supplier', (select receipt_id is not null and purchase_order_id = v_po and supplier_user_id = '11111111-0000-4000-8000-000000000003'::uuid and unit_cost = 200 from new_raw_material_lots where id = v_lot), '');
  perform pg_temp.t_ok('expiry date not invented when supplier gave none', (select expiry_date is null from new_raw_material_lots where id = v_lot), '');
  perform pg_temp.t_ok('ledger has RECEIVED entry for accepted qty', exists (select 1 from new_raw_material_ledger where lot_id = v_lot and entry_type = 'RECEIVED' and quantity = 60 and on_hand_after = 60), '');
  perform pg_temp.t_ok('receipt flags discrepancy', (select has_discrepancy from new_material_receipts where id = (v_j ->> 'receiptId')::uuid), '');
  perform pg_temp.t_as('3');
  perform pg_temp.t_ok('supplier notified of discrepancy', exists (select 1 from notifications where user_id = auth.uid() and event_key = 'receipt:' || (v_j ->> 'receiptId')), '');
  perform pg_temp.t_ok('supplier can read receipt but not the manufacturer lots/ledger', exists (select 1 from new_material_receipts where purchase_order_id = v_po)
    and not exists (select 1 from new_raw_material_lots) and not exists (select 1 from new_raw_material_ledger), '');
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker reads no receipts, lots, ledger or stock view', not exists (select 1 from new_material_receipts) and not exists (select 1 from new_raw_material_lots)
    and not exists (select 1 from new_raw_material_ledger) and not exists (select 1 from new_raw_material_stock), '');

  perform pg_temp.t_as('2');
  begin perform new_receive_material(v_po, 50, 0); perform pg_temp.t_ok('second receipt cannot exceed ordered total', false, 'ok');
  exception when others then perform pg_temp.t_ok('second receipt cannot exceed ordered total', true, sqlerrm); end;
  v_j := new_receive_material(v_po, 40, 0);
  select status into st from new_purchase_orders where id = v_po;
  perform pg_temp.t_ok('final delivery completes the PO -> RECEIVED', st = 'RECEIVED', st);
  perform pg_temp.t_ok('two lots, total on hand 100', (select sum(on_hand_quantity) from new_raw_material_stock where material_key = 'guntur red chilli') = 100 and
    (select count(*) from new_raw_material_lots where purchase_order_id = v_po) = 2, '');
end $$;
reset role;

do $$
declare v_lot uuid := pg_temp.t_get('lot')::uuid; n numeric; v_lot2 uuid;
begin
  perform pg_temp.t_as('2');
  begin insert into new_raw_material_lots (manufacturer_user_id, material_name, material_key, received_quantity, on_hand_quantity) values (auth.uid(), 'Fake', 'fake', 9999, 9999);
    perform pg_temp.t_ok('client cannot insert lots directly', false, 'ok'); exception when others then perform pg_temp.t_ok('client cannot insert lots directly', true, sqlerrm); end;
  begin update new_raw_material_lots set on_hand_quantity = 9999 where id = v_lot;
    get diagnostics n = row_count; perform pg_temp.t_ok('client cannot edit lot quantities directly', n = 0, 'rows=' || n);
  exception when others then perform pg_temp.t_ok('client cannot edit lot quantities directly', true, sqlerrm); end;
  begin perform new_raw_ledger_post(v_lot, 'ADJUSTED', 500, null, null, 'x', auth.uid()); perform pg_temp.t_ok('client cannot call ledger_post', false, 'ok');
  exception when others then perform pg_temp.t_ok('client cannot call ledger_post', true, sqlerrm); end;
  begin delete from new_raw_material_ledger; get diagnostics n = row_count; perform pg_temp.t_ok('client cannot delete ledger rows', n = 0, 'rows=' || n);
  exception when others then perform pg_temp.t_ok('client cannot delete ledger rows', true, sqlerrm); end;

  begin perform new_raw_stock_action(v_lot, 'waste', 500, 'spoiled'); perform pg_temp.t_ok('no negative stock: wasting more than on hand fails', false, 'ok');
  exception when others then perform pg_temp.t_ok('no negative stock: wasting more than on hand fails', true, sqlerrm); end;
  begin perform new_raw_stock_action(v_lot, 'adjust', -61, 'recount'); perform pg_temp.t_ok('no negative stock: adjustment below zero fails', false, 'ok');
  exception when others then perform pg_temp.t_ok('no negative stock: adjustment below zero fails', true, sqlerrm); end;
  begin perform new_raw_stock_action(v_lot, 'waste', 5, ''); perform pg_temp.t_ok('stock correction requires a reason', false, 'ok');
  exception when others then perform pg_temp.t_ok('stock correction requires a reason', true, sqlerrm); end;
  perform new_raw_stock_action(v_lot, 'waste', 5, 'Mould found');
  perform new_raw_stock_action(v_lot, 'return', 5, 'Returned to supplier');
  select on_hand_quantity into n from new_raw_material_lots where id = v_lot;
  perform pg_temp.t_ok('waste + return reduce stock and are ledgered', n = 50 and (select count(*) from new_raw_material_ledger where lot_id = v_lot and entry_type in ('WASTED','RETURNED')) = 2, n::text);
  perform pg_temp.t_as('5');
  begin perform new_raw_stock_action(v_lot, 'waste', 1, 'sabotage'); perform pg_temp.t_ok('attacker cannot touch another manufacturer lot', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot touch another manufacturer lot', true, sqlerrm); end;

  perform pg_temp.t_service();
  perform new_raw_ledger_post(v_lot, 'RESERVED', 30, 'batch', 'B-1', 'reserve for batch', null);
  perform pg_temp.t_ok('reservation reduces availability, not on hand', (select on_hand_quantity = 50 and reserved_quantity = 30 from new_raw_material_lots where id = v_lot), '');
  begin perform new_raw_ledger_post(v_lot, 'RESERVED', 30, 'batch', 'B-2', 'too much', null); perform pg_temp.t_ok('cannot reserve beyond available', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot reserve beyond available', true, sqlerrm); end;
  perform new_raw_ledger_post(v_lot, 'CONSUMED', 30, 'batch', 'B-1', 'consumed by batch', null, true);
  perform pg_temp.t_ok('consumption from reservation lowers on hand and reservation', (select on_hand_quantity = 20 and reserved_quantity = 0 from new_raw_material_lots where id = v_lot), '');
  begin perform new_raw_ledger_post(v_lot, 'CONSUMED', 30, 'batch', 'B-1', 'again', null, true); perform pg_temp.t_ok('duplicate consumption for the same batch blocked', false, 'ok');
  exception when others then perform pg_temp.t_ok('duplicate consumption for the same batch blocked', true, sqlerrm); end;
  begin perform new_raw_ledger_post(v_lot, 'CONSUMED', 25, 'batch', 'B-3', 'over', null); perform pg_temp.t_ok('cannot consume more than available', false, 'ok');
  exception when others then perform pg_temp.t_ok('cannot consume more than available', true, sqlerrm); end;
  begin update new_raw_material_ledger set quantity = 1 where lot_id = v_lot; perform pg_temp.t_ok('ledger is append-only even for the service role', false, 'ok');
  exception when others then perform pg_temp.t_ok('ledger is append-only even for the service role', true, sqlerrm); end;
  perform new_raw_ledger_post(v_lot, 'CONSUMED', 20, 'batch', 'B-4', 'drain', null);
  perform pg_temp.t_ok('depleted lot flagged DEPLETED', (select status = 'DEPLETED' from new_raw_material_lots where id = v_lot), '');

  perform pg_temp.t_as('2');
  perform new_raw_set_threshold('Guntur Red Chilli', 500);
  perform pg_temp.t_ok('stock view flags low stock against threshold', (select is_low_stock from new_raw_material_stock where material_key = 'guntur red chilli'), '');
  perform pg_temp.t_as('5');
  begin insert into storage.objects (bucket_id, name, owner) values ('material-receipt-photos', '11111111-0000-4000-8000-000000000002/evil.jpg', auth.uid());
    perform pg_temp.t_ok('attacker cannot upload into manufacturer photo folder', false, 'ok');
  exception when others then perform pg_temp.t_ok('attacker cannot upload into manufacturer photo folder', true, sqlerrm); end;
  perform pg_temp.t_as('2');
  insert into storage.objects (bucket_id, name, owner) values ('material-receipt-photos', '11111111-0000-4000-8000-000000000002/ok.jpg', auth.uid());
  perform pg_temp.t_ok('manufacturer uploads receiving photo to own folder', true, '');
end $$;
reset role;

select count(*) filter (where ok) pass, count(*) filter (where not ok) fail,
       string_agg(case when not ok then name || ': ' || detail end, ' | ') failures from t_results;
rollback;
