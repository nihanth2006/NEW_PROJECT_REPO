-- PicklePro Supplier Module migration 1 tests (shipments, delivery stages, invoices/receivables, godown ledger/transfers,
-- categories, privileges). Runs in a transaction that is rolled back; final SELECT returns one row per check.
-- Fixture users: 0001 customer, 0002 approved manufacturer, 0003 approved supplier, 0004 verification admin,
-- 0005 attacker (customer), 0006 unapproved supplier, 0007 super admin. Payments are not exercised here.
begin;

create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated, anon; grant all on t_results_seq_seq to authenticated, anon;
create temp table t_ctx (k text primary key, v text) on commit drop;
grant all on t_ctx to authenticated;

create function pg_temp.t_as(p_user text) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims',
    json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.t_anon() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  execute 'set local role anon';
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

-- ---------------------------------------------------------- fixtures (service role)
do $$
declare v_po1 uuid; v_po2 uuid; v_po3 uuid;
begin
  perform pg_temp.t_service();
  insert into new_purchase_orders (manufacturer_user_id, manufacturer_name, supplier_user_id, supplier_name, material_name,
    quantity, unit, price_per_unit, total_amount, payment_terms, credit_days, payment_status, status, confirmed_at)
  values ('11111111-0000-4000-8000-000000000002', 'Test Mfg', '11111111-0000-4000-8000-000000000003', 'Test FPO',
    'Test Carrot', 100, 'kg', 50, 5000, 'CREDIT', 30, 'CREDIT', 'CONFIRMED', now()) returning id into v_po1;
  insert into new_purchase_orders (manufacturer_user_id, manufacturer_name, supplier_user_id, supplier_name, material_name,
    quantity, unit, price_per_unit, total_amount)
  values ('11111111-0000-4000-8000-000000000002', 'Test Mfg', '11111111-0000-4000-8000-000000000003', 'Test FPO',
    'Test Lemon', 10, 'kg', 100, 1000) returning id into v_po2;  -- AWAITING_PAYMENT
  insert into new_purchase_orders (manufacturer_user_id, manufacturer_name, supplier_user_id, supplier_name, material_name,
    quantity, unit, price_per_unit, total_amount, payment_terms, credit_days, payment_status, status, confirmed_at)
  values ('11111111-0000-4000-8000-000000000002', 'Test Mfg', '11111111-0000-4000-8000-000000000003', 'Test FPO',
    'Test Garlic', 20, 'kg', 100, 2000, 'CREDIT', 30, 'CREDIT', 'CONFIRMED', now()) returning id into v_po3;
  perform pg_temp.t_set('po1', v_po1::text); perform pg_temp.t_set('po2', v_po2::text); perform pg_temp.t_set('po3', v_po3::text);
end $$;

-- ---------------------------------------------------------- categories
do $$
declare n int; v_ok boolean;
begin
  perform pg_temp.t_as('3');
  select count(*) into n from new_ingredient_categories where is_active;
  perform pg_temp.t_ok('supplier can read categories (>= 9 seeded)', n >= 9, n::text);
  begin insert into new_ingredient_categories (name) values ('Supplier Made Up'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier cannot create categories', not v_ok);
  perform pg_temp.t_as('7');
  insert into new_ingredient_categories (name, sort_order) values ('Test Admin Category', 999);
  perform pg_temp.t_ok('admin can create a category', exists (select 1 from new_ingredient_categories where name = 'Test Admin Category'));
  perform pg_temp.t_anon();
  begin perform 1 from new_ingredient_categories limit 1; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('anon cannot read categories', not v_ok);
end $$;

-- ---------------------------------------------------------- godowns, listings, transfers
do $$
declare g1 uuid; g2 uuid; l1 uuid; v_ok boolean; a numeric; tot numeric; n int; l2 uuid;
begin
  perform pg_temp.t_as('3');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code, contact_person, contact_number,
    storage_capacity_kg, godown_type)
  values (auth.uid(), 'T-Godown A', 'Yard 1', 'Guntur', 'AP', '522001', 'Ravi', '9999999999', 1000, 'Dry storage') returning id into g1;
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code)
  values (auth.uid(), 'T-Godown B', 'Yard 2', 'Guntur', 'AP', '522001') returning id into g2;
  perform pg_temp.t_set('g1', g1::text); perform pg_temp.t_set('g2', g2::text);
  begin
    insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg)
    values (auth.uid(), g1, 'T-Bad Category Item', 'Not A Category', 10, 10, 5); v_ok := true;
  exception when others then v_ok := false; end;
  perform pg_temp.t_ok('listing with unknown category rejected', not v_ok);
  insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg)
  values (auth.uid(), g1, 'T-Carrot', 'Vegetables', 500, 500, 40) returning id into l1;
  perform pg_temp.t_set('l1', l1::text);

  -- godown delete protection
  begin delete from new_supplier_godowns where id = g1; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('godown with stock cannot be deleted', not v_ok);
  perform pg_temp.t_ok('godown contact/capacity columns stored',
    (select contact_person = 'Ravi' and storage_capacity_kg = 1000 from new_supplier_godowns where id = g1));

  -- transfer
  perform new_transfer_stock(l1, g2, 120, 'balance');
  select available_quantity_kg, total_quantity_kg into a, tot from new_supplier_ingredients where id = l1;
  perform pg_temp.t_ok('transfer reduces source (500 to 380)', a = 380 and tot = 380, a || '/' || tot);
  select id, available_quantity_kg into l2, a from new_supplier_ingredients where godown_id = g2 and ingredient_name = 'T-Carrot';
  perform pg_temp.t_ok('transfer creates/credits destination listing (120)', a = 120, a::text);
  select count(*) into n from new_ingredient_stock_logs where ingredient_id in (l1, l2) and change_type in ('TRANSFER_OUT','TRANSFER_IN');
  perform pg_temp.t_ok('transfer writes TRANSFER_OUT and TRANSFER_IN ledger rows', n = 2, n::text);
  select count(*) into n from new_godown_stock_ledger where godown_id in (g1, g2) and change_type like 'TRANSFER%';
  perform pg_temp.t_ok('godown ledger view shows transfers', n = 2, n::text);
  perform pg_temp.t_ok('godown inventory view totals', (select stored_kg from new_godown_inventory where godown_id = g1) = 380
                                                  and (select free_capacity_kg from new_godown_inventory where godown_id = g1) = 620);
  begin perform new_transfer_stock(l1, g2, 9999, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('transfer above available stock rejected (no negative stock)', not v_ok);
  begin perform new_transfer_stock(l1, g1, 1, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('transfer to same godown rejected', not v_ok);
  begin perform new_transfer_stock(l1, g2, -5, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('negative transfer quantity rejected', not v_ok);
  perform pg_temp.t_as('5');
  begin perform new_transfer_stock(l1, g2, 1, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('attacker cannot transfer another supplier stock', not v_ok);
  select count(*) into n from new_stock_transfers; perform pg_temp.t_ok('attacker sees no transfers', n = 0, n::text);
  perform pg_temp.t_as('3');
  -- empty godown can be deleted
  perform new_transfer_stock(l2, g1, 120, 'back');
  delete from new_supplier_godowns where id = g2;
  perform pg_temp.t_ok('empty godown can be deleted', not exists (select 1 from new_supplier_godowns where id = g2));
  -- godown update RPC (fixes the missing RPC the Supplier Hub service calls)
  perform pg_temp.t_as('3');
  perform new_update_godown_and_sync_ingredients(g1, 'T-Godown A2', 'Yard 9', 'Guntur', 'AP', '522002', 'Ravi K', '8888888888', 2000, 'Cold store', 'REG-1', null);
  perform pg_temp.t_ok('godown update RPC saves profile fields',
    (select godown_name = 'T-Godown A2' and storage_capacity_kg = 2000 and contact_person = 'Ravi K' from new_supplier_godowns where id = g1));
  perform pg_temp.t_ok('godown update re-syncs listing address',
    (select godown_name = 'T-Godown A2' and godown_address = 'Yard 9' from new_supplier_ingredients where id = l1));
  begin perform new_update_godown_and_sync_ingredients(g1, 'T-Godown A2', 'a', 'b', 'c', 'd', null, null, 100, null, null, null); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('capacity below stored stock rejected', not v_ok);
  perform pg_temp.t_as('5');
  begin perform new_update_godown_and_sync_ingredients(g1, 'Hijack', 'a', 'b', 'c', 'd'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('another user cannot edit a supplier godown', not v_ok);
end $$;
reset role;

-- ---------------------------------------------------------- PO confirmation + shipments
do $$
declare v_ok boolean; sh1 public.new_shipments; sh2 public.new_shipments; po1 uuid := pg_temp.t_get('po1')::uuid;
        po2 uuid := pg_temp.t_get('po2')::uuid; po3 uuid := pg_temp.t_get('po3')::uuid; st text; n int; l1 uuid := pg_temp.t_get('l1')::uuid;
        g1 uuid := pg_temp.t_get('g1')::uuid;
begin
  perform pg_temp.t_as('2');
  begin perform new_supplier_confirm_po(po1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot confirm as supplier', not v_ok);
  perform pg_temp.t_as('5');
  begin perform new_supplier_confirm_po(po1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('attacker cannot confirm a PO', not v_ok);
  perform pg_temp.t_as('3');
  begin perform new_supplier_confirm_po(po2); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('unpaid/awaiting-payment PO cannot be accepted', not v_ok);
  begin perform new_ship_create(po1, 10); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('shipment blocked before supplier confirmation', not v_ok);
  perform new_supplier_confirm_po(po1);
  perform new_supplier_confirm_po(po1);  -- idempotent
  perform pg_temp.t_ok('supplier confirms a confirmed PO (idempotent)', (select supplier_confirmed_at is not null from new_purchase_orders where id = po1));

  begin perform new_ship_create(po1, 101); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('shipment above PO quantity rejected', not v_ok);
  sh1 := new_ship_create(po1, 60, g1, l1);
  perform pg_temp.t_ok('shipment starts at PREPARING', sh1.stage = 'PREPARING' and sh1.shipment_ref like 'PP-SH-%', sh1.stage);
  sh2 := new_ship_create(po1, 40, g1, l1);
  begin perform new_ship_create(po1, 1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('partial shipments cannot exceed PO total (60+40, +1 rejected)', not v_ok);

  begin perform new_ship_advance(sh1.id, 'DISPATCHED', '{}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('cannot skip stages (PREPARING to DISPATCHED)', not v_ok);
  perform new_ship_advance(sh1.id, 'ORDER_PREPARED', '{"prepared_quantity": 60}');
  perform new_ship_advance(sh1.id, 'PACKAGING_COMPLETED', '{"packaging_details": "20 jute bags"}');
  perform new_ship_advance(sh1.id, 'READY_FOR_DISPATCH', '{}');
  begin perform new_ship_advance(sh1.id, 'DISPATCHED', '{"remarks":"x"}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('dispatch requires transporter and tracking/vehicle', not v_ok);
  begin perform new_ship_advance(sh1.id, 'DISPATCHED', '{"transporter_name":"ABC Logistics"}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('dispatch requires tracking reference or vehicle', not v_ok);
  perform pg_temp.t_as('2');
  begin perform new_ship_advance(sh1.id, 'DISPATCHED', '{"transporter_name":"X","vehicle_number":"AP-1"}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot advance supplier shipment', not v_ok);
  perform pg_temp.t_as('3');
  perform new_ship_advance(sh1.id, 'DISPATCHED', '{"transporter_name":"ABC Logistics","vehicle_number":"AP-09-1234","tracking_reference":"LR-77","expected_arrival":"2030-01-05","proof_path":"p/dispatch.jpg"}');
  select status into st from new_purchase_orders where id = po1;
  perform pg_temp.t_ok('dispatch moves PO to DISPATCHED (existing state machine)', st = 'DISPATCHED', st);
  begin perform new_ship_advance(sh1.id, 'DISPATCHED', '{"transporter_name":"A","vehicle_number":"B"}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('duplicate dispatch rejected', not v_ok);
  begin perform new_ship_advance(sh1.id, 'CANCELLED', '{}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('dispatched shipment cannot be cancelled', not v_ok);
  begin perform new_ship_advance(sh1.id, 'DELIVERED', '{"proof_path":"p/pod.jpg"}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('cannot jump from DISPATCHED to DELIVERED', not v_ok);
  perform new_ship_advance(sh1.id, 'IN_TRANSIT', '{}');
  perform new_ship_advance(sh1.id, 'REACHED_DESTINATION', '{}');
  begin perform new_ship_advance(sh1.id, 'DELIVERED', '{}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('delivery requires proof of delivery', not v_ok);
  perform new_ship_advance(sh1.id, 'DELIVERED', '{"proof_path":"p/pod.jpg","remarks":"Received by Suresh"}');
  select status into st from new_purchase_orders where id = po1;
  perform pg_temp.t_ok('supplier delivery does NOT mark PO received (manufacturer inspects)', st = 'DISPATCHED', st);
  perform pg_temp.t_ok('seven stages + start recorded in history',
    (select count(*) from new_shipment_stage_history where shipment_id = sh1.id) = 8,
    (select count(*) from new_shipment_stage_history where shipment_id = sh1.id)::text);
  begin perform new_ship_advance(sh1.id, 'IN_TRANSIT', '{}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('delivered shipment is final', not v_ok);

  -- second (partial) shipment dispatches while PO already DISPATCHED
  perform new_ship_advance(sh2.id, 'ORDER_PREPARED', '{}');
  perform new_ship_advance(sh2.id, 'PACKAGING_COMPLETED', '{}');
  perform new_ship_advance(sh2.id, 'READY_FOR_DISPATCH', '{}');
  perform new_ship_advance(sh2.id, 'DISPATCHED', '{"transporter_name":"ABC","tracking_reference":"LR-78"}');
  perform pg_temp.t_ok('second partial shipment dispatches while PO already dispatched',
    (select stage from new_shipments where id = sh2.id) = 'DISPATCHED');

  -- cancel before dispatch
  perform new_supplier_confirm_po(po3);
  declare sh3 public.new_shipments; begin
    sh3 := new_ship_create(po3, 5);
    sh3 := new_ship_advance(sh3.id, 'CANCELLED', '{"remarks":"customer changed"}');
    perform pg_temp.t_ok('shipment can be cancelled before dispatch (frees quantity)', sh3.stage = 'CANCELLED');
    perform new_ship_create(po3, 20);
    perform pg_temp.t_ok('cancelled shipment quantity can be re-planned', true);
  end;

end $$;
reset role;

-- ---------------------------------------------------------- visibility, notifications, privileges
do $$
declare n int; v_ok boolean; po1 uuid := pg_temp.t_get('po1')::uuid;
begin
  perform pg_temp.t_as('2');
  select count(*) into n from new_shipments where purchase_order_id = po1;
  perform pg_temp.t_ok('manufacturer sees shipments of own PO', n = 2, n::text);
  select count(*) into n from notifications where user_id = '11111111-0000-4000-8000-000000000002' and notification_type = 'SHIPMENT';
  perform pg_temp.t_ok('manufacturer notified on shipment stages', n >= 8, n::text);
  begin update new_shipments set stage = 'DELIVERED' where purchase_order_id = po1; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot write shipments directly', not v_ok);
  perform pg_temp.t_as('3');
  begin update new_shipments set stage = 'DELIVERED' where purchase_order_id = po1; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier cannot write shipments directly (RPC only)', not v_ok);
  begin insert into new_shipments (purchase_order_id, supplier_user_id, manufacturer_user_id, material_name, quantity)
        values (po1, auth.uid(), '11111111-0000-4000-8000-000000000002', 'x', 1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier cannot insert shipments directly', not v_ok);
  perform pg_temp.t_as('5');
  select count(*) into n from new_shipments; perform pg_temp.t_ok('attacker sees no shipments', n = 0, n::text);
  select count(*) into n from new_shipment_stage_history; perform pg_temp.t_ok('attacker sees no shipment history', n = 0, n::text);
  perform pg_temp.t_as('6');
  begin perform new_ship_create(po1, 1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('unapproved supplier cannot create shipments', not v_ok);
  perform pg_temp.t_anon();
  begin perform 1 from new_shipments limit 1; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('anon cannot read shipments', not v_ok);
  begin perform new_ship_create(po1, 1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('anon cannot call shipment RPC', not v_ok);
end $$;
reset role;

-- ---------------------------------------------------------- invoices + receivables
do $$
declare inv public.new_supplier_invoices; inv2 public.new_supplier_invoices; v_ok boolean; r record; n int;
        po1 uuid := pg_temp.t_get('po1')::uuid; po2 uuid := pg_temp.t_get('po2')::uuid;
begin
  perform pg_temp.t_as('3');
  begin perform new_supplier_generate_invoice(po2, 5, null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('no invoice for unconfirmed (awaiting-payment) PO', not v_ok);
  begin perform new_supplier_generate_invoice(po1, null, null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('invoice requires an explicit tax rate (never assumed)', not v_ok);
  inv := new_supplier_generate_invoice(po1, 5, null, 'Test invoice');
  perform pg_temp.t_ok('invoice from real PO: subtotal 5000, tax 250, total 5250',
    inv.subtotal = 5000 and inv.tax_amount = 250 and inv.total_amount = 5250 and inv.invoice_number like 'PP-INV-%',
    inv.subtotal || '/' || inv.tax_amount || '/' || inv.total_amount);
  inv2 := new_supplier_generate_invoice(po1, 18, null, '');
  perform pg_temp.t_ok('invoice generation is idempotent (one per PO)', inv2.id = inv.id and inv2.tax_rate = 5);
  perform pg_temp.t_ok('due date = invoice date + credit days (30)', inv.due_date = inv.invoice_date + 30, inv.due_date::text);
  select * into r from new_supplier_receivables where invoice_id = inv.id;
  perform pg_temp.t_ok('new invoice is UNPAID with full outstanding, nothing invented as paid',
    r.payment_state = 'UNPAID' and r.amount_received = 0 and r.outstanding_amount = 5250, r.payment_state);
  perform new_supplier_record_receipt(inv.id, 1000, 'BANK_TRANSFER', 'UTR1', null, '');
  select * into r from new_supplier_receivables where invoice_id = inv.id;
  perform pg_temp.t_ok('part receipt gives PARTIALLY_PAID, outstanding 4250', r.payment_state = 'PARTIALLY_PAID' and r.outstanding_amount = 4250, r.payment_state || ' ' || r.outstanding_amount);
  begin perform new_supplier_record_receipt(inv.id, 500, 'BANK_TRANSFER', 'UTR1', null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('duplicate receipt reference rejected', not v_ok);
  begin perform new_supplier_record_receipt(inv.id, 5000, 'CASH', 'big', null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('receipt above outstanding rejected', not v_ok);
  begin perform new_supplier_record_receipt(inv.id, 0, 'CASH', 'zero', null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('zero receipt rejected', not v_ok);
  perform pg_temp.t_as('2');
  select count(*) into n from new_supplier_invoices where id = inv.id; perform pg_temp.t_ok('manufacturer sees own invoice', n = 1, n::text);
  select count(*) into n from new_supplier_invoice_receipts; perform pg_temp.t_ok('manufacturer cannot see supplier receipts ledger', n = 0, n::text);
  begin perform new_supplier_generate_invoice(po1, 0, null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot generate supplier invoice', not v_ok);
  begin perform new_supplier_record_receipt(inv.id, 1, 'CASH', 'm', null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot record supplier receipts', not v_ok);
  perform pg_temp.t_as('5');
  select count(*) into n from new_supplier_invoices; perform pg_temp.t_ok('attacker sees no invoices', n = 0, n::text);
  select count(*) into n from new_supplier_receivables; perform pg_temp.t_ok('attacker sees no receivables', n = 0, n::text);
  perform pg_temp.t_as('3');
  perform new_supplier_record_receipt(inv.id, 4250, 'CASH', 'final', null, '');
  select * into r from new_supplier_receivables where invoice_id = inv.id;
  perform pg_temp.t_ok('full settlement gives PAID, outstanding 0', r.payment_state = 'PAID' and r.outstanding_amount = 0, r.payment_state);
  perform pg_temp.t_service();
  update new_purchase_orders set status = 'CONFIRMED', payment_terms = 'CREDIT', payment_status = 'CREDIT', credit_days = 5 where id = po2;
  perform pg_temp.t_as('3');
  inv2 := new_supplier_generate_invoice(po2, 0, null, '');
  perform pg_temp.t_service();
  update new_supplier_invoices set invoice_date = current_date - 40, due_date = current_date - 10 where id = inv2.id;
  perform pg_temp.t_as('3');
  select * into r from new_supplier_receivables where invoice_id = inv2.id;
  perform pg_temp.t_ok('unpaid past due date shows OVERDUE', r.payment_state = 'OVERDUE', r.payment_state);
  begin delete from new_supplier_invoices where id = inv2.id; v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier cannot delete invoices', not v_ok);
end $$;
reset role;

-- ---------------------------------------------------------- privileges / audit
do $$
declare n int;
begin
  perform pg_temp.t_service();
  select count(*) into n from supplier_audit_logs where supplier_id = '11111111-0000-4000-8000-000000000003'
     and action in ('SHIPMENT_CREATED','SHIPMENT_DISPATCHED','INVOICE_GENERATED','STOCK_TRANSFER','PO_CONFIRMED','RECEIPT_RECORDED');
  perform pg_temp.t_ok('supplier audit log records shipments, invoices, transfers, receipts', n >= 6, n::text);
  select count(*) into n from pg_class c, aclexplode(c.relacl) a
   where c.relnamespace = 'public'::regnamespace and c.relname in ('new_ingredient_categories','new_stock_transfers','new_shipments',
       'new_shipment_stage_history','new_supplier_invoices','new_supplier_invoice_receipts','new_godown_stock_ledger',
       'new_godown_inventory','new_supplier_receivables')
     and a.grantee::regrole::text in ('anon','authenticated') and a.privilege_type in ('TRUNCATE','REFERENCES','TRIGGER');
  perform pg_temp.t_ok('no TRUNCATE/REFERENCES/TRIGGER for clients on new relations', n = 0, n::text);
  select count(*) into n from pg_class c, aclexplode(c.relacl) a
   where c.relnamespace = 'public'::regnamespace and c.relname in ('new_shipments','new_supplier_invoices','new_stock_transfers')
     and a.grantee::regrole::text = 'anon';
  perform pg_temp.t_ok('anon has no grants on shipments/invoices/transfers', n = 0, n::text);
  select count(*) into n from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
     and c.relname in ('new_ingredient_categories','new_stock_transfers','new_shipments','new_shipment_stage_history',
       'new_supplier_invoices','new_supplier_invoice_receipts') and not c.relrowsecurity;
  perform pg_temp.t_ok('RLS enabled on all new tables', n = 0, n::text);
end $$;

select seq, case when ok then 'PASS' else 'FAIL' end as result, name, detail from t_results order by seq;
rollback;
