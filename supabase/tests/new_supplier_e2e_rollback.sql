-- PicklePro supplier <-> manufacturer end-to-end workflow test, run against the live database WITHOUT leaving data.
-- Everything happens inside one DO block that always ends by raising 'E2E_RESULT:<json>', so Postgres rolls back
-- every insert, notification and audit row. The result JSON is in the error message.
--
-- Identities switch with request.jwt.claims + SET LOCAL ROLE authenticated, so RLS, guards and RPC checks run as
-- they do for real users. Uses the fixed test accounts (…002 approved manufacturer, …003 approved supplier A,
-- …006 draft supplier B, …001 customer).
do $e2e$
declare
  mfg  constant uuid := '11111111-0000-4000-8000-000000000002';
  supA constant uuid := '11111111-0000-4000-8000-000000000003';
  supB constant uuid := '11111111-0000-4000-8000-000000000006';
  cust constant uuid := '11111111-0000-4000-8000-000000000001';
  res jsonb := '{}'::jsonb;
  v_req uuid; v_offer uuid; v_po uuid; v_ship uuid; v_inv uuid; v_cnt int; v_txt text; v_num numeric; j jsonb;
  v_audit_before int; v_notif_before int;
  po record; sh record; rv record;
begin
  select count(*) into v_audit_before from public.supplier_audit_logs where supplier_id = supA;
  select count(*) into v_notif_before from public.notifications where user_id = mfg;

  -- 1. Manufacturer publishes an open request.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.new_open_requests (manufacturer_user_id, ingredient_name, required_quantity, unit, delivery_location, status, maximum_expected_price)
  values (mfg, 'E2E ROLLBACK Mustard', 10, 'kg', 'E2E test location', 'open', 120) returning id into v_req;
  res := res || jsonb_build_object('01_request_published', v_req is not null);

  -- 2. Draft supplier B cannot see or answer it.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_open_requests where id = v_req;
  res := res || jsonb_build_object('02_draft_supplier_cannot_see_request', v_cnt = 0);
  begin
    insert into public.new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price) values (v_req, supB, 10, 90);
    res := res || jsonb_build_object('03_draft_supplier_offer_refused', false);
  exception when others then res := res || jsonb_build_object('03_draft_supplier_offer_refused', true);
  end;

  -- 3. Customer cannot see it either.
  perform set_config('request.jwt.claims', json_build_object('sub', cust, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_open_requests where id = v_req;
  res := res || jsonb_build_object('04_customer_cannot_see_request', v_cnt = 0);

  -- 4. Approved supplier A sees it and submits an offer (owner forced to A by the guard, even if spoofed).
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_open_requests where id = v_req;
  res := res || jsonb_build_object('05_approved_supplier_sees_request', v_cnt = 1);
  insert into public.new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price, supplier_message)
  values (v_req, supB, 10, 100, 'E2E offer') returning id, supplier_user_id::text into v_offer, v_txt;
  res := res || jsonb_build_object('06_offer_owner_forced_to_session', v_txt = supA::text);

  -- 5. Manufacturer accepts the offer -> conversation, quotation and purchase order.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  j := public.new_accept_open_request_offer(v_offer);
  v_po := nullif(j->>'purchaseOrderId', '')::uuid;
  select * into po from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('07_offer_accepted_po_created', v_po is not null and po.status = 'AWAITING_PAYMENT'
    and po.quantity = 10 and po.price_per_unit = 100 and po.supplier_user_id = supA);

  -- 6. Supplier B cannot read or act on A's purchase order.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('08_other_supplier_cannot_read_po', v_cnt = 0);
  begin
    perform public.new_ship_create(v_po, 1, null, null);
    res := res || jsonb_build_object('09_other_supplier_cannot_ship', false);
  exception when others then res := res || jsonb_build_object('09_other_supplier_cannot_ship', true);
  end;

  -- 7. Supplier A: cannot accept before payment/credit; grants credit (payment gateway is out of scope); accepts.
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  begin
    perform public.new_supplier_confirm_po(v_po);
    res := res || jsonb_build_object('10_confirm_blocked_while_awaiting_payment', false);
  exception when others then res := res || jsonb_build_object('10_confirm_blocked_while_awaiting_payment', true);
  end;
  perform public.new_po_grant_credit(v_po, 30, 'E2E credit');
  perform public.new_supplier_confirm_po(v_po);
  select * into po from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('11_po_confirmed_on_credit', po.status = 'CONFIRMED' and po.payment_status = 'CREDIT' and po.supplier_confirmed_at is not null);

  -- 8. Shipment: create, over-quantity refused, stages in order, dispatch and delivery require evidence.
  select id into v_ship from public.new_ship_create(v_po, 10, null, null);
  res := res || jsonb_build_object('12_shipment_created', v_ship is not null);
  begin
    perform public.new_ship_create(v_po, 1, null, null);
    res := res || jsonb_build_object('13_over_quantity_shipment_refused', false);
  exception when others then res := res || jsonb_build_object('13_over_quantity_shipment_refused', true);
  end;
  begin
    perform public.new_ship_advance(v_ship, 'DISPATCHED', '{}'::jsonb);
    res := res || jsonb_build_object('14_stage_skip_refused', false);
  exception when others then res := res || jsonb_build_object('14_stage_skip_refused', true);
  end;
  perform public.new_ship_advance(v_ship, 'ORDER_PREPARED', '{"prepared_quantity":"10"}'::jsonb);
  perform public.new_ship_advance(v_ship, 'PACKAGING_COMPLETED', '{"packaging_details":"E2E 10 x 1 kg"}'::jsonb);
  perform public.new_ship_advance(v_ship, 'READY_FOR_DISPATCH', '{}'::jsonb);
  begin
    perform public.new_ship_advance(v_ship, 'DISPATCHED', '{}'::jsonb);
    res := res || jsonb_build_object('15_dispatch_without_transporter_refused', false);
  exception when others then res := res || jsonb_build_object('15_dispatch_without_transporter_refused', true);
  end;
  perform public.new_ship_advance(v_ship, 'DISPATCHED', jsonb_build_object('transporter_name', 'E2E Transport', 'vehicle_number', 'E2E-0000'));
  select * into po from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('16_dispatch_moves_po_to_dispatched', po.status = 'DISPATCHED');
  perform public.new_ship_advance(v_ship, 'IN_TRANSIT', '{}'::jsonb);
  perform public.new_ship_advance(v_ship, 'REACHED_DESTINATION', '{}'::jsonb);
  begin
    perform public.new_ship_advance(v_ship, 'DELIVERED', '{}'::jsonb);
    res := res || jsonb_build_object('17_delivery_without_proof_refused', false);
  exception when others then res := res || jsonb_build_object('17_delivery_without_proof_refused', true);
  end;
  perform public.new_ship_advance(v_ship, 'DELIVERED', jsonb_build_object('proof_path', supA::text || '/' || v_ship::text || '/e2e-pod.pdf'));
  select * into sh from public.new_shipments where id = v_ship;
  res := res || jsonb_build_object('18_shipment_delivered_with_proof', sh.stage = 'DELIVERED' and sh.proof_of_delivery_path is not null);

  -- 9. Manufacturer receives: quality inspection splits accepted / rejected quantities.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  begin
    perform public.new_receive_material(v_po, 11, 0, null, 'A', null, null, '', '', '{}');
    res := res || jsonb_build_object('19_over_acceptance_refused', false);
  exception when others then res := res || jsonb_build_object('19_over_acceptance_refused', true);
  end;
  begin
    perform public.new_receive_material(v_po, 8, 2, '', 'A', null, null, '', '', '{}');
    res := res || jsonb_build_object('20_rejection_requires_reason', false);
  exception when others then res := res || jsonb_build_object('20_rejection_requires_reason', true);
  end;
  perform public.new_receive_material(v_po, 8, 2, 'E2E moisture above spec', 'A', 'E2E-BATCH', null, 'E2E rack', 'E2E', '{}');
  select * into po from public.new_purchase_orders where id = v_po;
  select * into rv from public.new_material_receipts where purchase_order_id = v_po;
  res := res || jsonb_build_object('21_receipt_recorded', rv.accepted_quantity = 8 and rv.rejected_quantity = 2 and rv.delivered_quantity = 10,
    '21_po_quantities', jsonb_build_object('status', po.status, 'received', po.received_quantity, 'accepted', po.accepted_quantity, 'rejected', po.rejected_quantity));

  -- 10. Supplier invoices the PO; receivables track a partial receipt.
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  select id, total_amount into v_inv, v_num from public.new_supplier_generate_invoice(v_po, 5, null, 'E2E invoice');
  res := res || jsonb_build_object('22_invoice_bills_accepted_qty_plus_tax', v_num = 840.00);
  perform public.new_supplier_record_receipt(v_inv, 500, 'BANK_TRANSFER', 'E2E-REF', null, 'E2E partial');
  select outstanding_amount into v_num from public.new_supplier_receivables where invoice_id = v_inv;
  res := res || jsonb_build_object('23_receivable_outstanding_after_partial_payment', v_num = 340.00);

  -- 11. Visibility of the invoice: manufacturer yes, other supplier no.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_invoices where id = v_inv;
  res := res || jsonb_build_object('24_manufacturer_sees_invoice', v_cnt = 1);
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_invoices where id = v_inv;
  res := res || jsonb_build_object('25_other_supplier_cannot_see_invoice', v_cnt = 0);
  select count(*) into v_cnt from public.new_shipments where id = v_ship;
  res := res || jsonb_build_object('26_other_supplier_cannot_see_shipment', v_cnt = 0);

  -- 12. Audit trail and notifications were written (checked with elevated rights).
  execute 'reset role';
  select count(*) - v_audit_before into v_cnt from public.supplier_audit_logs where supplier_id = supA;
  res := res || jsonb_build_object('27_supplier_audit_rows_added', v_cnt);
  select count(*) - v_notif_before into v_cnt from public.notifications where user_id = mfg;
  res := res || jsonb_build_object('28_manufacturer_notifications_added', v_cnt);

  raise exception 'E2E_RESULT:%', res::text;
end
$e2e$;
