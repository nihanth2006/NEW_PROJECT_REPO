-- PicklePro supplier end-to-end procurement chain + cross-supplier RLS, run in a rolled-back transaction.
-- Open request -> offer -> accepted -> PO -> credit terms (payments are NOT exercised) -> supplier accepts -> two partial shipments
-- through every delivery stage -> manufacturer receives (accepted/rejected) -> raw material stock -> PO closed -> invoice -> receipts.
-- Fixture users: 0001 customer, 0002 approved manufacturer, 0003 approved supplier, 0005 attacker, 0006 second approved supplier (made here).
begin;

create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated, anon; grant all on t_results_seq_seq to authenticated, anon;
create temp table t_ctx (k text primary key, v text) on commit drop;
grant all on t_ctx to authenticated;
create function pg_temp.t_as(p_user text) returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', '11111111-0000-4000-8000-00000000000' || p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.t_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true); end $$;
create function pg_temp.t_ok(p_name text, p_ok boolean, p_detail text default '') returns void language sql as $$
  insert into t_results (name, ok, detail) values (p_name, coalesce(p_ok, false), coalesce(p_detail, '')); $$;
create function pg_temp.t_set(p_k text, p_v text) returns void language sql as $$
  insert into t_ctx values (p_k, p_v) on conflict (k) do update set v = excluded.v; $$;
create function pg_temp.t_get(p_k text) returns text language sql as $$ select v from t_ctx where k = p_k $$;

-- second approved supplier (service role), so isolation between suppliers can be tested
do $$
begin
  perform pg_temp.t_service();
  insert into supplier_profiles (id, org_name, contact_person, email, mobile, verification_status)
  values ('11111111-0000-4000-8000-000000000006', 'Other FPO', 'Other', 'u6@x.test', '9000000006', 'APPROVED')
  on conflict (id) do update set verification_status = 'APPROVED';
  perform pg_temp.t_ok('fixture: second approved supplier exists',
    exists (select 1 from supplier_profiles where id = '11111111-0000-4000-8000-000000000006' and verification_status = 'APPROVED'));
end $$;

-- ---------------------------------------------------------- supplier stock + manufacturer open request + offer
do $$
declare g uuid; l uuid; v_req uuid; v_offer uuid; v_j jsonb; po new_purchase_orders; v_before numeric;
begin
  perform pg_temp.t_as('3');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code)
  values (auth.uid(), 'E2E Godown', 'Yard', 'Guntur', 'AP', '522001') returning id into g;
  insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, price_per_kg)
  values (auth.uid(), g, 'E2E Carrot', 'Vegetables', 200, 200, 40) returning id into l;
  perform pg_temp.t_set('g', g::text); perform pg_temp.t_set('l', l::text);

  perform pg_temp.t_as('2');
  select coalesce(sum(on_hand_quantity), 0) into v_before from new_raw_material_stock where material_name = 'E2E Carrot';
  perform pg_temp.t_ok('manufacturer sees supplier listing in marketplace', exists (select 1 from new_supplier_ingredients where id = l));
  insert into new_open_requests (manufacturer_user_id, ingredient_name, ingredient_category, required_quantity, unit, delivery_location, required_delivery_date, status)
  values (auth.uid(), 'E2E Carrot', 'Vegetables', 100, 'kg', 'Plant', current_date + 10, 'open');
  select id into v_req from new_open_requests where ingredient_name = 'E2E Carrot' and manufacturer_user_id = auth.uid();

  perform pg_temp.t_as('3');
  perform pg_temp.t_ok('supplier sees the incoming open request', exists (select 1 from new_open_requests where id = v_req));
  insert into new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price, supplier_message)
  values (v_req, auth.uid(), 100, 45, 'E2E offer') returning id into v_offer;
  perform pg_temp.t_as('2');
  v_j := new_accept_open_request_offer(v_offer);
  select * into po from new_purchase_orders where id = (v_j ->> 'purchaseOrderId')::uuid;
  perform pg_temp.t_ok('accepted offer creates one PO (100 x 45 = 4500, awaiting payment)', po.total_amount = 4500 and po.status = 'AWAITING_PAYMENT', po.status);
  perform pg_temp.t_ok('shared conversation created for the PO', po.conversation_id is not null);
  perform pg_temp.t_set('po', po.id::text);
  perform pg_temp.t_set('before', v_before::text);

  perform pg_temp.t_as('3');
  perform pg_temp.t_ok('supplier sees the same PO under Orders (NEW)', (select status from new_purchase_orders where id = po.id) = 'AWAITING_PAYMENT'
     and (select supplier_confirmed_at from new_purchase_orders where id = po.id) is null);
  perform new_po_grant_credit(po.id, 15, 'e2e');
  perform new_supplier_confirm_po(po.id);
  perform pg_temp.t_ok('PO confirmed by credit terms, then accepted by supplier', (select status = 'CONFIRMED' and supplier_confirmed_at is not null from new_purchase_orders where id = po.id));
end $$;

-- ---------------------------------------------------------- two partial shipments, every stage; manufacturer receives
do $$
declare po uuid := pg_temp.t_get('po')::uuid; g uuid := pg_temp.t_get('g')::uuid; l uuid := pg_temp.t_get('l')::uuid;
        s1 new_shipments; s2 new_shipments; r jsonb; st text; v_stock numeric; v_acc numeric; stage text;
begin
  perform pg_temp.t_as('3');
  s1 := new_ship_create(po, 60, g, l);
  s2 := new_ship_create(po, 40, g, l);
  foreach stage in array array['ORDER_PREPARED','PACKAGING_COMPLETED','READY_FOR_DISPATCH'] loop s1 := new_ship_advance(s1.id, stage, '{}'); end loop;
  s1 := new_ship_advance(s1.id, 'DISPATCHED', '{"transporter_name":"E2E Logistics","vehicle_number":"AP-1","tracking_reference":"LR-1"}');
  foreach stage in array array['IN_TRANSIT','REACHED_DESTINATION'] loop s1 := new_ship_advance(s1.id, stage, '{}'); end loop;
  s1 := new_ship_advance(s1.id, 'DELIVERED', '{"proof_path":"x/pod1.jpg"}');
  perform pg_temp.t_ok('shipment 1 walked through all seven stages to DELIVERED', s1.stage = 'DELIVERED' and s1.delivered_at is not null);
  select status into st from new_purchase_orders where id = po;
  perform pg_temp.t_ok('PO is DISPATCHED, not received, after supplier delivery', st = 'DISPATCHED', st);

  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('manufacturer sees the shipment and tracking', (select tracking_reference from new_shipments where id = s1.id) = 'LR-1');
  select count(*) into v_acc from new_raw_material_stock where material_name = 'E2E Carrot' and on_hand_quantity > 0;
  perform pg_temp.t_ok('nothing enters manufacturer stock before inspection', v_acc = pg_temp.t_get('before')::numeric or (select coalesce(sum(on_hand_quantity),0) from new_raw_material_stock where material_name = 'E2E Carrot') = pg_temp.t_get('before')::numeric);
  r := new_receive_material(po, 55, 5, 'bruised', '', 'LOT-E2E-1', null, 'Cold room', 'first load');
  select coalesce(sum(on_hand_quantity), 0) into v_stock from new_raw_material_stock where material_name = 'E2E Carrot';
  perform pg_temp.t_ok('only accepted quantity (55 of 60) enters raw stock', v_stock - pg_temp.t_get('before')::numeric = 55, v_stock::text);
  perform pg_temp.t_ok('PO partially received with 5 rejected', (select status = 'PARTIALLY_RECEIVED' and rejected_quantity = 5 from new_purchase_orders where id = po));

  perform pg_temp.t_as('3');
  foreach stage in array array['ORDER_PREPARED','PACKAGING_COMPLETED','READY_FOR_DISPATCH'] loop s2 := new_ship_advance(s2.id, stage, '{}'); end loop;
  s2 := new_ship_advance(s2.id, 'DISPATCHED', '{"transporter_name":"E2E Logistics","tracking_reference":"LR-2"}');
  perform pg_temp.t_ok('second shipment dispatches after a partial receipt (PO back to DISPATCHED)', (select status from new_purchase_orders where id = po) = 'DISPATCHED');
  foreach stage in array array['IN_TRANSIT','REACHED_DESTINATION'] loop s2 := new_ship_advance(s2.id, stage, '{}'); end loop;
  s2 := new_ship_advance(s2.id, 'DELIVERED', '{"proof_path":"x/pod2.jpg"}');

  perform pg_temp.t_as('2');
  r := new_receive_material(po, 40, 0, null, '', 'LOT-E2E-2', null, 'Cold room', 'second load');
  select coalesce(sum(on_hand_quantity), 0) into v_stock from new_raw_material_stock where material_name = 'E2E Carrot';
  perform pg_temp.t_ok('stock now 95 (55 + 40); rejected 5 never entered stock', v_stock - pg_temp.t_get('before')::numeric = 95, v_stock::text);
  perform pg_temp.t_ok('PO stays PARTIALLY_RECEIVED while 5 rejected units are short of the ordered 100 (existing receiving rule), 95 accepted', (select status = 'PARTIALLY_RECEIVED' and accepted_quantity = 95 and rejected_quantity = 5 from new_purchase_orders where id = po));
  perform new_po_update_status(po, 'CLOSED', 'done');
  perform pg_temp.t_ok('manufacturer closes the PO', (select status from new_purchase_orders where id = po) = 'CLOSED');

  perform pg_temp.t_as('3');
  perform pg_temp.t_ok('supplier sees PO in COMPLETED terms (closed)', (select status from new_purchase_orders where id = po) = 'CLOSED');
end $$;

-- ---------------------------------------------------------- invoice, receipts, receivables
do $$
declare po uuid := pg_temp.t_get('po')::uuid; inv new_supplier_invoices; r record;
begin
  perform pg_temp.t_as('3');
  inv := new_supplier_generate_invoice(po, 0, null, 'E2E');
  perform pg_temp.t_ok('invoice for the real PO total (4500, no tax)', inv.total_amount = 4500 and inv.tax_amount = 0);
  perform new_supplier_record_receipt(inv.id, 4500, 'BANK_TRANSFER', 'E2E-UTR', null, '');
  select * into r from new_supplier_receivables where invoice_id = inv.id;
  perform pg_temp.t_ok('receivable shows PAID, outstanding 0', r.payment_state = 'PAID' and r.outstanding_amount = 0, r.payment_state);
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('manufacturer can read the invoice', exists (select 1 from new_supplier_invoices where id = inv.id));
end $$;

-- ---------------------------------------------------------- cross-supplier / cross-role isolation
do $$
declare n int; v_ok boolean; po uuid := pg_temp.t_get('po')::uuid; g uuid := pg_temp.t_get('g')::uuid; l uuid := pg_temp.t_get('l')::uuid;
begin
  perform pg_temp.t_as('6');
  select count(*) into n from new_purchase_orders; perform pg_temp.t_ok('supplier B sees none of supplier A purchase orders', n = 0, n::text);
  select count(*) into n from new_shipments; perform pg_temp.t_ok('supplier B sees none of supplier A shipments', n = 0, n::text);
  select count(*) into n from new_shipment_stage_history; perform pg_temp.t_ok('supplier B sees no shipment history', n = 0, n::text);
  select count(*) into n from new_supplier_invoices; perform pg_temp.t_ok('supplier B sees none of supplier A invoices', n = 0, n::text);
  select count(*) into n from new_supplier_receivables; perform pg_temp.t_ok('supplier B sees no receivables of supplier A', n = 0, n::text);
  select count(*) into n from new_supplier_invoice_receipts; perform pg_temp.t_ok('supplier B sees no receipts of supplier A', n = 0, n::text);
  select count(*) into n from new_supplier_godowns; perform pg_temp.t_ok('supplier B sees none of supplier A godowns', n = 0, n::text);
  select count(*) into n from new_supplier_ingredients; perform pg_temp.t_ok('supplier B sees none of supplier A listings (privacy fix)', n = 0, n::text);
  select count(*) into n from new_ingredient_stock_logs; perform pg_temp.t_ok('supplier B sees no stock ledger of supplier A', n = 0, n::text);
  select count(*) into n from new_godown_stock_ledger; perform pg_temp.t_ok('supplier B sees no godown ledger of supplier A', n = 0, n::text);
  select count(*) into n from new_stock_transfers; perform pg_temp.t_ok('supplier B sees no transfers of supplier A', n = 0, n::text);
  select count(*) into n from supplier_audit_logs where supplier_id = '11111111-0000-4000-8000-000000000003';
  perform pg_temp.t_ok('supplier B cannot read supplier A audit log', n = 0, n::text);
  begin perform new_supplier_confirm_po(po); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier B cannot confirm supplier A PO', not v_ok);
  begin perform new_ship_create(po, 1); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier B cannot create shipments on supplier A PO', not v_ok);
  begin perform new_transfer_stock(l, g, 1, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier B cannot transfer supplier A stock', not v_ok);
  begin perform new_supplier_generate_invoice(po, 0, null, ''); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier B cannot invoice supplier A PO', not v_ok);
  begin update new_supplier_ingredients set available_quantity_kg = 9999 where id = l; get diagnostics n = row_count; v_ok := n > 0; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier B cannot modify supplier A stock', not v_ok);
  begin update supplier_profiles set verification_status = 'APPROVED', supplier_type = 'Individual Farmer' where id = auth.uid(); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('supplier cannot change own verification status / type', not v_ok);

  perform pg_temp.t_as('1');
  select count(*) into n from new_shipments; perform pg_temp.t_ok('customer sees no shipments', n = 0, n::text);
  select count(*) into n from new_supplier_invoices; perform pg_temp.t_ok('customer sees no invoices', n = 0, n::text);
  select count(*) into n from new_supplier_ingredients; perform pg_temp.t_ok('customer sees no supplier listings', n = 0, n::text);
  select count(*) into n from new_stock_transfers; perform pg_temp.t_ok('customer sees no stock transfers', n = 0, n::text);

  perform pg_temp.t_as('2');
  begin update new_supplier_ingredients set available_quantity_kg = 1 where id = l; get diagnostics n = row_count; v_ok := n > 0; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot modify supplier stock', not v_ok);
  select count(*) into n from new_supplier_invoice_receipts; perform pg_temp.t_ok('manufacturer cannot read supplier receipts', n = 0, n::text);
  begin perform new_ship_advance((select id from new_shipments limit 1), 'DELIVERED', '{}'); v_ok := true; exception when others then v_ok := false; end;
  perform pg_temp.t_ok('manufacturer cannot advance supplier shipments', not v_ok);

  perform pg_temp.t_as('7');
  select count(*) into n from new_shipments; perform pg_temp.t_ok('super admin can read shipments for oversight', n >= 2, n::text);
end $$;

select seq, case when ok then 'PASS' else 'FAIL' end as result, name, detail from t_results order by seq;
rollback;
