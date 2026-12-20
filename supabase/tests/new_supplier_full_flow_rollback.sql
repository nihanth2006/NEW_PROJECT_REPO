-- PicklePro supplier module: the complete 20-step supplier <-> manufacturer workflow, run against the live database
-- WITHOUT leaving data. One DO block that always ends by raising 'FLOW_RESULT:<json>', so Postgres rolls back every
-- row it wrote (profiles, documents, godowns, listings, requests, POs, shipments, receipts, lots, invoices,
-- notifications, audit rows). Only sequences (PO / invoice numbers) advance.
--
-- Runs as real users through request.jwt.claims + SET LOCAL ROLE authenticated, so RLS, guard triggers and RPC
-- checks apply. Accounts: …006 draft supplier B (registers here), …004 admin, …002 approved manufacturer,
-- …003 approved supplier A (used only for isolation checks).
do $flow$
declare
  mfg   constant uuid := '11111111-0000-4000-8000-000000000002';
  supA  constant uuid := '11111111-0000-4000-8000-000000000003';
  adm   constant uuid := '11111111-0000-4000-8000-000000000004';
  supB  constant uuid := '11111111-0000-4000-8000-000000000006';
  res jsonb := '{}'::jsonb;
  v_cat text; v_gd uuid; v_ing uuid; v_ing_small uuid; v_req uuid; v_offer uuid; v_po uuid; v_ship uuid; v_inv uuid;
  v_cnt int; v_num numeric; v_txt text; j jsonb; v_status text;
  po record; ing record; lot record;
begin
  select name into v_cat from public.new_ingredient_categories where is_active order by name limit 1;

  -- 1-2. Supplier B (draft) uploads the required private documents and submits the application.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    perform public.submit_supplier_application('FLOW submit without documents');
    res := res || jsonb_build_object('01_submit_without_documents_refused', false);
  exception when others then res := res || jsonb_build_object('01_submit_without_documents_refused', true);
  end;
  -- The document guard requires the file to exist in the supplier's private folder (rolled back with everything else).
  insert into storage.objects (bucket_id, name, owner, owner_id, metadata)
  select 'supplier-documents', supB::text || '/flow-' || d || '.pdf', supB, supB::text, '{"mimetype":"application/pdf","size":1024}'::jsonb
    from unnest(array['pan_card', 'bank_proof', 'business_registration']) d;
  insert into public.supplier_documents (supplier_id, doc_type, file_name, mime_type, file_size_bytes, storage_bucket, storage_path)
  select supB, d, 'flow-' || d || '.pdf', 'application/pdf', 1024, 'supplier-documents', supB::text || '/flow-' || d || '.pdf'
    from unnest(array['pan_card', 'bank_proof', 'business_registration']) d;
  perform public.submit_supplier_application('FLOW submission');
  select verification_status into v_status from public.supplier_profiles where id = supB;
  res := res || jsonb_build_object('02_application_submitted_pending', v_status = 'PENDING');

  -- Pending supplier cannot perform approved-supplier operations.
  begin
    insert into public.new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code)
    values (supB, 'FLOW pending godown', 'FLOW address', 'Guntur', 'Andhra Pradesh', '522001');
    select count(*) into v_cnt from public.new_supplier_godowns where godown_name = 'FLOW pending godown';
    res := res || jsonb_build_object('03_pending_supplier_godown_note', v_cnt);
  exception when others then res := res || jsonb_build_object('03_pending_supplier_godown_note', 'refused');
  end;
  begin
    insert into public.new_supplier_ingredients (supplier_user_id, ingredient_name, ingredient_category, available_quantity_kg, price_per_kg, quality_grade)
    values (supB, 'FLOW pending listing', v_cat, 10, 50, 'A');
    res := res || jsonb_build_object('03b_pending_supplier_listing_refused', false);
  exception when others then res := res || jsonb_build_object('03b_pending_supplier_listing_refused', true);
  end;
  -- Supplier cannot approve itself.
  begin
    update public.supplier_profiles set verification_status = 'APPROVED' where id = supB;
    select verification_status into v_status from public.supplier_profiles where id = supB;
    res := res || jsonb_build_object('04_self_approval_blocked', v_status <> 'APPROVED');
  exception when others then res := res || jsonb_build_object('04_self_approval_blocked', true);
  end;

  -- 3. Admin approves.
  perform set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  perform public.admin_review_supplier_application(supB, 'approve', 'FLOW approval', null);
  select verification_status into v_status from public.supplier_profiles where id = supB;
  res := res || jsonb_build_object('05_admin_approved', v_status = 'APPROVED');

  -- 4. Supplier B creates a godown; photo paths are validated server-side.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  insert into public.new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code, storage_capacity_kg)
  values (supB, 'FLOW Godown', 'FLOW address', 'Guntur', 'Andhra Pradesh', '522001', 1000) returning id into v_gd;
  res := res || jsonb_build_object('06_godown_created', v_gd is not null);
  begin
    update public.new_supplier_godowns set photo_paths = jsonb_build_array(supA::text || '/product-photos/x.jpg') where id = v_gd;
    res := res || jsonb_build_object('07_foreign_godown_photo_refused', false);
  exception when others then res := res || jsonb_build_object('07_foreign_godown_photo_refused', true);
  end;
  begin
    update public.new_supplier_godowns set photo_paths = jsonb_build_array(supB::text || '/product-photos/../x.jpg') where id = v_gd;
    res := res || jsonb_build_object('08_traversal_godown_photo_refused', false);
  exception when others then res := res || jsonb_build_object('08_traversal_godown_photo_refused', true);
  end;
  begin
    update public.new_supplier_godowns set photo_paths = (select jsonb_agg(supB::text || '/product-photos/' || g || '.jpg') from generate_series(1, 7) g) where id = v_gd;
    res := res || jsonb_build_object('09_seventh_godown_photo_refused', false);
  exception when others then res := res || jsonb_build_object('09_seventh_godown_photo_refused', true);
  end;
  update public.new_supplier_godowns set photo_paths = jsonb_build_array(supB::text || '/product-photos/flow.jpg') where id = v_gd;
  res := res || jsonb_build_object('10_own_godown_photo_saved', true);

  -- Supplier A cannot see or change B's godown.
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  update public.new_supplier_godowns set godown_name = 'FLOW hijack' where id = v_gd;
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_godowns where id = v_gd and godown_name = 'FLOW Godown';
  res := res || jsonb_build_object('11_other_supplier_cannot_edit_godown', v_cnt = 1);

  -- 5-6. Ingredient listings with recorded stock (one large, one small for the over-dispatch check).
  insert into public.new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, available_quantity_kg, price_per_kg, quality_grade)
  values (supB, v_gd, 'FLOW Mustard', v_cat, 50, 95, 'A') returning id into v_ing;
  insert into public.new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category, available_quantity_kg, price_per_kg, quality_grade)
  values (supB, v_gd, 'FLOW Small lot', v_cat, 3, 95, 'A') returning id into v_ing_small;
  select * into ing from public.new_supplier_ingredients where id = v_ing;
  res := res || jsonb_build_object('12_listing_stock_recorded', ing.available_quantity_kg = 50 and ing.godown_name = 'FLOW Godown');
  select count(*) into v_cnt from public.new_ingredient_stock_logs where ingredient_id = v_ing and change_type = 'CREATED';
  res := res || jsonb_build_object('13_stock_ledger_created_row', v_cnt = 1);

  -- 7. Manufacturer creates an open request.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  insert into public.new_open_requests (manufacturer_user_id, ingredient_name, required_quantity, unit, delivery_location, status, maximum_expected_price)
  values (mfg, 'FLOW Mustard', 10, 'kg', 'FLOW location', 'open', 120) returning id into v_req;

  -- 8. Supplier B views and responds; 10. the offer is the quotation (price and quantity).
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_open_requests where id = v_req;
  res := res || jsonb_build_object('14_approved_supplier_sees_request', v_cnt = 1);
  insert into public.new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price, supplier_message)
  values (v_req, supB, 10, 100, 'FLOW offer') returning id into v_offer;

  -- 11-12. Manufacturer accepts -> conversation, quotation, purchase order.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  j := public.new_accept_open_request_offer(v_offer);
  v_po := nullif(j->>'purchaseOrderId', '')::uuid;
  select * into po from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('15_po_created_from_accepted_offer', po.supplier_user_id = supB and po.quantity = 10 and po.price_per_unit = 100);
  -- 9. Business chat conversation for the deal exists between the two parties.
  select count(*) into v_cnt from public.new_business_conversations where manufacturer_user_id = mfg and supplier_user_id = supB;
  res := res || jsonb_build_object('16_deal_conversation_exists', v_cnt >= 1);

  -- 13. Supplier confirms (credit terms; the payment gateway is on hold and not exercised).
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  perform public.new_po_grant_credit(v_po, 30, 'FLOW credit');
  perform public.new_supplier_confirm_po(v_po);
  select status into v_status from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('17_po_confirmed', v_status = 'CONFIRMED');

  -- 14. Prepare and dispatch from the listing; dispatch deducts the listing stock.
  select id into v_ship from public.new_ship_create(v_po, 10, null, v_ing);
  perform public.new_ship_advance(v_ship, 'ORDER_PREPARED', '{"prepared_quantity":"10"}'::jsonb);
  perform public.new_ship_advance(v_ship, 'PACKAGING_COMPLETED', '{"packaging_details":"FLOW 10 x 1 kg"}'::jsonb);
  perform public.new_ship_advance(v_ship, 'READY_FOR_DISPATCH', '{}'::jsonb);
  select available_quantity_kg into v_num from public.new_supplier_ingredients where id = v_ing;
  res := res || jsonb_build_object('18_stock_unchanged_before_dispatch', v_num = 50);
  perform public.new_ship_advance(v_ship, 'DISPATCHED', jsonb_build_object('transporter_name', 'FLOW Transport', 'vehicle_number', 'FLOW-0000'));
  select * into ing from public.new_supplier_ingredients where id = v_ing;
  res := res || jsonb_build_object('19_dispatch_deducted_stock', ing.available_quantity_kg = 40 and ing.sold_quantity_kg = 10);
  select count(*) into v_cnt from public.new_ingredient_stock_logs where ingredient_id = v_ing and change_type = 'SOLD' and delta_kg = -10;
  res := res || jsonb_build_object('20_stock_ledger_sold_row', v_cnt = 1);

  -- 15. Proof upload path and delivery.
  perform public.new_ship_advance(v_ship, 'IN_TRANSIT', '{}'::jsonb);
  perform public.new_ship_advance(v_ship, 'REACHED_DESTINATION', '{}'::jsonb);
  perform public.new_ship_advance(v_ship, 'DELIVERED', jsonb_build_object('proof_path', supB::text || '/' || v_ship::text || '/flow-pod.pdf'));
  select count(*) into v_cnt from public.new_shipments where id = v_ship and stage = 'DELIVERED';
  res := res || jsonb_build_object('21_delivered_with_proof', v_cnt = 1);

  -- 16-19. Manufacturer receives and inspects: 8 accepted, 2 rejected; only 8 enter raw-material inventory.
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  j := public.new_receive_material(v_po, 8, 2, 'FLOW moisture above spec', 'A', 'FLOW-BATCH', null, 'FLOW rack', 'FLOW', '{}');
  select * into lot from public.new_raw_material_lots where purchase_order_id = v_po;
  res := res || jsonb_build_object('22_inventory_lot_only_accepted_qty', lot.received_quantity = 8, '22_lots_for_po', (select count(*) from public.new_raw_material_lots where purchase_order_id = v_po));
  select status into v_status from public.new_purchase_orders where id = v_po;
  res := res || jsonb_build_object('23_po_partially_received', v_status = 'PARTIALLY_RECEIVED');
  select count(*) into v_cnt from public.new_material_receipts where purchase_order_id = v_po and has_discrepancy;
  res := res || jsonb_build_object('24_discrepancy_recorded', v_cnt = 1);

  -- 20. Supplier invoices; receivable outstanding tracked.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select id, total_amount into v_inv, v_num from public.new_supplier_generate_invoice(v_po, 5, null, 'FLOW invoice');
  res := res || jsonb_build_object('25_invoice_bills_8_accepted_kg', v_inv is not null and v_num = 840.00);
  select outstanding_amount into v_num from public.new_supplier_receivables where invoice_id = v_inv;
  res := res || jsonb_build_object('26_receivable_outstanding_full_invoice', v_num = 840.00);

  -- Over-dispatch from a small listing is refused (3 kg available).
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  insert into public.new_open_requests (manufacturer_user_id, ingredient_name, required_quantity, unit, delivery_location, status, maximum_expected_price)
  values (mfg, 'FLOW Small lot', 5, 'kg', 'FLOW location', 'open', 120) returning id into v_req;
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  insert into public.new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price) values (v_req, supB, 5, 100) returning id into v_offer;
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  j := public.new_accept_open_request_offer(v_offer);
  v_po := nullif(j->>'purchaseOrderId', '')::uuid;
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  perform public.new_po_grant_credit(v_po, 30, 'FLOW credit');
  perform public.new_supplier_confirm_po(v_po);
  select id into v_ship from public.new_ship_create(v_po, 5, null, v_ing_small);
  perform public.new_ship_advance(v_ship, 'ORDER_PREPARED', '{}'::jsonb);
  perform public.new_ship_advance(v_ship, 'PACKAGING_COMPLETED', '{}'::jsonb);
  perform public.new_ship_advance(v_ship, 'READY_FOR_DISPATCH', '{}'::jsonb);
  begin
    perform public.new_ship_advance(v_ship, 'DISPATCHED', jsonb_build_object('transporter_name', 'FLOW Transport', 'vehicle_number', 'FLOW-0001'));
    res := res || jsonb_build_object('27_over_dispatch_refused', false);
  exception when others then
    select available_quantity_kg into v_num from public.new_supplier_ingredients where id = v_ing_small;
    res := res || jsonb_build_object('27_over_dispatch_refused', v_num = 3);
  end;

  -- Isolation: supplier A sees none of B's listings' private rows it does not own via writes, nor B's PO / invoice.
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_invoices where id = v_inv;
  res := res || jsonb_build_object('28_other_supplier_cannot_see_invoice', v_cnt = 0);
  select count(*) into v_cnt from public.new_purchase_orders where supplier_user_id = supB;
  res := res || jsonb_build_object('29_other_supplier_cannot_see_pos', v_cnt = 0);
  update public.new_supplier_ingredients set available_quantity_kg = 9999 where id = v_ing;
  execute 'reset role';
  select available_quantity_kg into v_num from public.new_supplier_ingredients where id = v_ing;
  res := res || jsonb_build_object('30_other_supplier_cannot_change_stock', v_num = 40);

  raise exception 'FLOW_RESULT:%', res::text;
end
$flow$;
