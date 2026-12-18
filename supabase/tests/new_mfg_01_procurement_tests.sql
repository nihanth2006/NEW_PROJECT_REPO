-- PicklePro Manufacturer Module — procurement / unified chat / quotation / PO / payment security tests.
-- Runs inside a transaction that is rolled back. Final SELECT returns one row per check.
-- Fixture users: 0002 approved manufacturer, 0003 approved supplier, 0006 unapproved supplier,
-- 0001 customer, 0005 attacker (customer), 0004 verification admin.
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
declare v_g uuid; v_l uuid; v_name text; v_res numeric;
begin
  perform pg_temp.t_as('3');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code)
  values (auth.uid(), 'Guntur Main Godown', 'Mirchi Yard', 'Guntur', 'Andhra Pradesh', '522001') returning id into v_g;
  insert into new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, ingredient_category,
    total_quantity_kg, available_quantity_kg, reserved_quantity_kg, quality_grade, price_per_kg, supplier_business_name)
  values (auth.uid(), v_g, 'Guntur Red Chilli', 'Spices & Chillies', 500, 500, 999, 'Grade A', 210, 'Fake Name')
  returning id, supplier_business_name, reserved_quantity_kg into v_l, v_name, v_res;
  perform pg_temp.t_ok('supplier publishes listing; name/reserved forced server-side',
    v_name = 'Test FPO' and v_res = 0, v_name || ' reserved=' || v_res);
  perform pg_temp.t_set('listing', v_l::text);
  perform pg_temp.t_set('godown', v_g::text);
  update new_supplier_ingredients set reserved_quantity_kg = 50, sold_quantity_kg = 10 where id = v_l;
  select reserved_quantity_kg into v_res from new_supplier_ingredients where id = v_l;
  perform pg_temp.t_ok('supplier cannot edit reserved/sold directly', v_res = 0, v_res::text);
end $$;
reset role;

do $$
begin
  perform pg_temp.t_as('6');
  begin
    insert into new_supplier_ingredients (supplier_user_id, ingredient_name, available_quantity_kg)
    values (auth.uid(), 'Mustard', 10);
    perform pg_temp.t_ok('unapproved supplier blocked from listing', false, 'insert succeeded');
  exception when others then
    perform pg_temp.t_ok('unapproved supplier blocked from listing', true, sqlerrm);
  end;
end $$;
reset role;

do $$
declare n int;
begin
  perform pg_temp.t_as('1');
  select count(*) into n from new_supplier_ingredients;
  perform pg_temp.t_ok('customer cannot read supplier listings', n = 0, n::text);
  perform pg_temp.t_as('2');
  select count(*) into n from new_supplier_ingredients where id = pg_temp.t_get('listing')::uuid;
  perform pg_temp.t_ok('approved manufacturer reads marketplace listing', n = 1, n::text);
end $$;
reset role;

-- ------------------------------------------------------------- direct requirement + reservation
do $$
declare v_r uuid; v_sup uuid; v_j jsonb; v_avail numeric;
begin
  perform pg_temp.t_as('2');
  insert into new_manufacturer_requirements (manufacturer_user_id, supplier_user_id, ingredient_listing_id, ingredient_name,
    required_quantity_kg, desired_purchase_date, desired_delivery_date, status)
  values (auth.uid(), '11111111-0000-4000-8000-000000000005', pg_temp.t_get('listing')::uuid, 'X', 120, current_date, current_date + 7, 'confirmed')
  returning id, supplier_user_id into v_r, v_sup;
  perform pg_temp.t_ok('requirement supplier/status derived from listing',
    v_sup = '11111111-0000-4000-8000-000000000003'::uuid, v_sup::text);
  perform pg_temp.t_set('requirement', v_r::text);
  begin
    perform new_confirm_requirement_and_reserve_stock(v_r, 'confirm', '');
    perform pg_temp.t_ok('manufacturer cannot confirm own requirement', false, 'confirmed');
  exception when others then perform pg_temp.t_ok('manufacturer cannot confirm own requirement', true, sqlerrm); end;

  perform pg_temp.t_as('3');
  v_j := new_confirm_requirement_and_reserve_stock(v_r, 'confirm', 'Ready to supply');
  select available_quantity_kg into v_avail from new_supplier_ingredients where id = pg_temp.t_get('listing')::uuid;
  perform pg_temp.t_ok('supplier confirm reserves listing stock', v_avail = 380 and v_j -> 'requirement' ->> 'status' = 'confirmed',
    'available=' || v_avail);

  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker cannot read requirement',
    not exists (select 1 from new_manufacturer_requirements where id = v_r), '');
end $$;
reset role;

-- ------------------------------------------------------------- unified chat
do $$
declare v_c text; v_name text; v_m text; v_role text; v_sender uuid; n int;
begin
  perform pg_temp.t_as('2');
  insert into new_business_conversations (id, manufacturer_user_id, supplier_user_id, request_id, ingredient_name,
    required_quantity, unit, manufacturer_name, requirement_id)
  values ('conv-client', auth.uid(), '11111111-0000-4000-8000-000000000003', pg_temp.t_get('requirement'),
          'Guntur Red Chilli', 120, 'kg', 'Spoofed Name', pg_temp.t_get('requirement'))
  returning id, manufacturer_name into v_c, v_name;
  perform pg_temp.t_ok('conversation created with server id + verified names', v_c like 'conv-%' and v_c <> 'conv-client' and v_name = 'Test Pickles Pvt', v_c || ' ' || v_name);
  perform pg_temp.t_set('conv', v_c);

  insert into new_business_messages (id, conversation_id, sender_id, sender_role, message_type, text, content)
  values ('m1', v_c, '11111111-0000-4000-8000-000000000003', 'supplier', 'text', 'Hello, need 120 kg', 'Hello, need 120 kg')
  returning id, sender_role, sender_id into v_m, v_role, v_sender;
  perform pg_temp.t_ok('message sender identity forced from JWT', v_role = 'manufacturer' and v_sender = auth.uid(), v_role);

  begin
    insert into new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata)
    values ('m2', v_c, auth.uid(), 'manufacturer', 'payment_request', 'PAID', '{"cardType":"payment_request"}');
    perform pg_temp.t_ok('client cannot forge payment_request card', false, 'inserted');
  exception when others then perform pg_temp.t_ok('client cannot forge payment_request card', true, sqlerrm); end;

  begin
    insert into new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata) values
      ('m2a', v_c, auth.uid(), 'manufacturer', 'text', 'ok', '{}'),
      ('m2b', v_c, auth.uid(), 'manufacturer', 'payment_request', 'PAID', '{"cardType":"payment_request"}');
    perform pg_temp.t_ok('multi-row insert cannot smuggle server-only card', false, 'inserted');
  exception when others then perform pg_temp.t_ok('multi-row insert cannot smuggle server-only card', true, sqlerrm); end;

  begin
    insert into new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, attachment_path, attachment_mime_type, attachment_size)
    values ('m3', v_c, auth.uid(), 'manufacturer', 'pdf', '', 'conv-other/documents/a.pdf', 'application/pdf', 100);
    perform pg_temp.t_ok('attachment outside conversation folder rejected', false, 'inserted');
  exception when others then perform pg_temp.t_ok('attachment outside conversation folder rejected', true, sqlerrm); end;

  begin
    update new_business_messages set content = 'edited' where id = v_m;
    perform pg_temp.t_ok('messages are immutable for clients', false, 'updated');
  exception when others then perform pg_temp.t_ok('messages are immutable for clients', true, sqlerrm); end;

  perform pg_temp.t_as('5');
  select count(*) into n from new_business_messages where conversation_id = v_c;
  perform pg_temp.t_ok('attacker cannot read conversation messages', n = 0, n::text);
  begin
    insert into new_business_messages (id, conversation_id, sender_id, sender_role, content) values ('m4', v_c, auth.uid(), 'supplier', 'hi');
    perform pg_temp.t_ok('attacker cannot post into conversation', false, 'inserted');
  exception when others then perform pg_temp.t_ok('attacker cannot post into conversation', true, sqlerrm); end;
  begin
    insert into new_business_conversations (id, manufacturer_user_id, supplier_user_id) values
      ('x', '11111111-0000-4000-8000-000000000002', '11111111-0000-4000-8000-000000000003');
    perform pg_temp.t_ok('attacker cannot open chat between other parties', false, 'inserted');
  exception when others then perform pg_temp.t_ok('attacker cannot open chat between other parties', true, sqlerrm); end;

  perform pg_temp.t_as('3');
  select supplier_unread_count into n from new_business_conversations where id = v_c;
  perform pg_temp.t_ok('supplier unread count incremented', n = 1, n::text);
  perform new_chat_mark_read(v_c);
  select supplier_unread_count into n from new_business_conversations where id = v_c;
  perform pg_temp.t_ok('mark read clears unread + read receipt',
    n = 0 and (select delivery_status from new_business_messages where id = v_m) = 'read', n::text);
  perform pg_temp.t_ok('notification delivered to supplier',
    exists (select 1 from notifications where user_id = auth.uid() and event_key = 'chat:' || v_m), '');
end $$;
reset role;

-- ------------------------------------------------------------- quotation → PO
do $$
declare v_q text; v_status text; v_po uuid; v_po_status text; v_total numeric;
begin
  perform pg_temp.t_as('2');
  insert into new_business_chat_quotations (conversation_id, manufacturer_user_id, supplier_user_id, material_name,
    required_quantity, unit, required_grade, expected_price, quoted_price_per_unit, status, requirement_id)
  values (pg_temp.t_get('conv'), auth.uid(), auth.uid(), 'Guntur Red Chilli', 120, 'kg', 'Grade A', 200, 1, 'Accepted', pg_temp.t_get('requirement'))
  returning id, status into v_q, v_status;
  perform pg_temp.t_ok('manufacturer quotation request forced to Sent without quote fields',
    v_status = 'Sent' and (select quoted_price_per_unit from new_business_chat_quotations where id = v_q) is null, v_status);
  perform pg_temp.t_set('quote', v_q);
  begin
    update new_business_chat_quotations set status = 'Quoted', quoted_price_per_unit = 1, available_quantity = 120 where id = v_q;
    perform pg_temp.t_ok('manufacturer cannot submit supplier quote', false, 'updated');
  exception when others then perform pg_temp.t_ok('manufacturer cannot submit supplier quote', true, sqlerrm); end;
  begin
    update new_business_chat_quotations set status = 'Accepted' where id = v_q;
    perform pg_temp.t_ok('cannot accept before supplier quotes', false, 'updated');
  exception when others then perform pg_temp.t_ok('cannot accept before supplier quotes', true, sqlerrm); end;

  perform pg_temp.t_as('3');
  update new_business_chat_quotations set status = 'Viewed' where id = v_q;
  update new_business_chat_quotations set status = 'Quoted', quoted_price_per_unit = 205, available_quantity = 150,
    quoted_grade = 'Grade A', delivery_commitment = '5 days' where id = v_q returning status into v_status;
  perform pg_temp.t_ok('supplier submits formal quotation', v_status = 'Quoted', v_status);
  begin
    update new_business_chat_quotations set status = 'Accepted' where id = v_q;
    perform pg_temp.t_ok('supplier cannot accept own quotation', false, 'updated');
  exception when others then perform pg_temp.t_ok('supplier cannot accept own quotation', true, sqlerrm); end;

  perform pg_temp.t_as('2');
  update new_business_chat_quotations set status = 'Accepted' where id = v_q;
  select linked_purchase_order_id into v_po from new_business_chat_quotations where id = v_q;
  select status, total_amount into v_po_status, v_total from new_purchase_orders where id = v_po;
  perform pg_temp.t_ok('accepting quotation creates PO awaiting payment (qty=min(req,avail))',
    v_po is not null and v_po_status = 'AWAITING_PAYMENT' and v_total = 120 * 205, coalesce(v_po_status, 'null') || ' ' || coalesce(v_total::text, ''));
  perform pg_temp.t_set('po', v_po::text);
  perform pg_temp.t_ok('system message posted for PO creation',
    exists (select 1 from new_business_messages where conversation_id = pg_temp.t_get('conv') and message_type = 'system'
            and metadata ->> 'event' = 'po_created'), '');
  begin
    update new_business_chat_quotations set status = 'Rejected' where id = v_q;
    perform pg_temp.t_ok('accepted quotation is final', false, 'updated');
  exception when others then perform pg_temp.t_ok('accepted quotation is final', true, sqlerrm); end;
  begin
    update new_purchase_orders set status = 'CONFIRMED', payment_status = 'PAID' where id = v_po;
    perform pg_temp.t_ok('client cannot mark PO paid directly', false, 'updated');
  exception when others then perform pg_temp.t_ok('client cannot mark PO paid directly', true, sqlerrm); end;
  begin
    perform new_b2b_payment_mark_paid('spr-x', 'order_x', 'pay_x', 100, 'upi', 'checkout_verify', null);
    perform pg_temp.t_ok('client cannot call payment mark_paid', false, 'called');
  exception when others then perform pg_temp.t_ok('client cannot call payment mark_paid', true, sqlerrm); end;
  begin
    perform new_po_update_status(v_po, 'RECEIVED', '');
    perform pg_temp.t_ok('PO cannot be marked RECEIVED by status update', false, 'updated');
  exception when others then perform pg_temp.t_ok('PO cannot be marked RECEIVED by status update', true, sqlerrm); end;
end $$;
reset role;

-- ------------------------------------------------------------- payment (service role = Edge Function)
do $$
declare r new_supplier_payment_requests; v_po uuid := pg_temp.t_get('po')::uuid; v_chk jsonb; p new_purchase_orders;
begin
  perform pg_temp.t_service();
  v_chk := new_b2b_payment_check(v_po, '11111111-0000-4000-8000-000000000002');
  perform pg_temp.t_ok('payment check rejects non-supplier', (v_chk ->> 'ok')::boolean = false, v_chk ->> 'error');
  v_chk := new_b2b_payment_check(v_po, '11111111-0000-4000-8000-000000000003');
  perform pg_temp.t_ok('payment amount derived from PO in paise', (v_chk ->> 'amountPaise')::bigint = 2460000, v_chk::text);
  r := new_b2b_payment_register(v_po, '11111111-0000-4000-8000-000000000003', 'order_TEST123', 'test', '', null);
  perform pg_temp.t_ok('payment request + chat card created', r.status = 'CREATED' and r.chat_message_id is not null
    and exists (select 1 from new_business_messages m where m.id = r.chat_message_id and m.message_type = 'payment_request'), r.id);
  begin
    perform new_b2b_payment_register(v_po, '11111111-0000-4000-8000-000000000003', 'order_TEST124', 'test', '', null);
    perform pg_temp.t_ok('duplicate active payment request blocked', false, 'created');
  exception when others then perform pg_temp.t_ok('duplicate active payment request blocked', true, sqlerrm); end;
  begin
    perform new_b2b_payment_mark_paid(r.id, 'order_TEST123', 'pay_1', 100, 'upi', 'checkout_verify');
    perform pg_temp.t_ok('amount mismatch never marks PAID', false, 'paid');
  exception when others then perform pg_temp.t_ok('amount mismatch never marks PAID', true, sqlerrm); end;
  r := new_b2b_payment_mark_paid(r.id, 'order_TEST123', 'pay_TEST1', 2460000, 'upi', 'checkout_verify');
  r := new_b2b_payment_mark_paid(r.id, 'order_TEST123', 'pay_TEST1', 2460000, 'upi', 'razorpay_webhook', 'evt_1');
  select * into p from new_purchase_orders where id = v_po;
  perform pg_temp.t_ok('verified payment confirms PO (idempotent)',
    r.status = 'PAID' and p.payment_status = 'PAID' and p.status = 'CONFIRMED'
    and (select count(*) from new_supplier_payment_history where payment_request_id = r.id and payment_status = 'PAID') = 1,
    p.status || '/' || p.payment_status);
end $$;
reset role;

do $$
declare p new_purchase_orders; v_po uuid := pg_temp.t_get('po')::uuid;
begin
  perform pg_temp.t_as('3');
  begin
    perform new_po_update_status(v_po, 'DISPATCHED', 'sent', null);
    perform pg_temp.t_ok('dispatch requires reference', false, 'dispatched');
  exception when others then perform pg_temp.t_ok('dispatch requires reference', true, sqlerrm); end;
  p := new_po_update_status(v_po, 'DISPATCHED', 'Truck left', 'AP07 TX 1234');
  perform pg_temp.t_ok('supplier dispatches confirmed PO', p.status = 'DISPATCHED', p.status);
  perform pg_temp.t_as('5');
  perform pg_temp.t_ok('attacker cannot read PO', not exists (select 1 from new_purchase_orders where id = v_po), '');
  perform pg_temp.t_ok('attacker cannot read payment requests', not exists (select 1 from new_supplier_payment_requests), '');
end $$;
reset role;

-- ------------------------------------------------------------- open request → offer → PO; credit terms
do $$
declare v_req uuid; v_offer uuid; v_status text; v_j jsonb; p new_purchase_orders; n int;
begin
  perform pg_temp.t_as('2');
  insert into new_open_requests (manufacturer_user_id, ingredient_name, ingredient_category, required_quantity, unit,
    delivery_location, required_delivery_date, status, offers_count)
  values (auth.uid(), 'Mustard Seeds', 'Spices & Chillies', 80, 'kg', 'Guntur', current_date + 10, 'open', 99)
  returning id, status into v_req, v_status;
  perform pg_temp.t_ok('manufacturer publishes open request', v_status = 'open'
    and (select offers_count from new_open_requests where id = v_req) = 0, v_status);

  perform pg_temp.t_as('6');
  select count(*) into n from new_open_requests where id = v_req;
  perform pg_temp.t_ok('unapproved supplier cannot see open requests', n = 0, n::text);

  perform pg_temp.t_as('3');
  insert into new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price, supplier_message, status)
  values (v_req, auth.uid(), 80, 95, 'Fresh stock', 'accepted') returning id, status into v_offer, v_status;
  perform pg_temp.t_ok('supplier submits offer (status forced submitted)', v_status = 'submitted', v_status);
  begin
    insert into new_open_request_offers (request_id, supplier_user_id, offered_quantity, offered_price) values (v_req, auth.uid(), 10, 90);
    perform pg_temp.t_ok('one active offer per supplier', false, 'inserted');
  exception when others then perform pg_temp.t_ok('one active offer per supplier', true, sqlerrm); end;

  perform pg_temp.t_as('2');
  select status into v_status from new_open_requests where id = v_req;
  perform pg_temp.t_ok('request moves to offers_received', v_status = 'offers_received', v_status);
  v_j := new_accept_open_request_offer(v_offer);
  select * into p from new_purchase_orders where id = (v_j ->> 'purchaseOrderId')::uuid;
  perform pg_temp.t_ok('accepting offer creates chat + PO', p.total_amount = 7600 and p.status = 'AWAITING_PAYMENT'
    and (select status from new_open_requests where id = v_req) = 'accepted', v_j::text);
  perform pg_temp.t_set('po2', p.id::text);

  perform pg_temp.t_as('3');
  p := new_po_grant_credit(p.id, 30, 'Regular buyer');
  perform pg_temp.t_ok('supplier credit terms confirm PO without payment', p.status = 'CONFIRMED' and p.payment_status = 'CREDIT', p.status);
end $$;
reset role;

-- ------------------------------------------------------------- storage policies
do $$
declare v_c text := pg_temp.t_get('conv');
begin
  perform pg_temp.t_as('3');
  insert into storage.objects (bucket_id, name, owner) values ('business-chat-attachments', v_c || '/images/test.png', auth.uid());
  perform pg_temp.t_ok('participant can upload to conversation folder', true, '');
  perform pg_temp.t_as('5');
  begin
    insert into storage.objects (bucket_id, name, owner) values ('business-chat-attachments', v_c || '/images/evil.png', auth.uid());
    perform pg_temp.t_ok('non-participant upload blocked', false, 'inserted');
  exception when others then perform pg_temp.t_ok('non-participant upload blocked', true, sqlerrm); end;
  perform pg_temp.t_ok('non-participant cannot list attachments',
    not exists (select 1 from storage.objects where bucket_id = 'business-chat-attachments'), '');
end $$;
reset role;

select seq, case when ok then 'PASS' else 'FAIL' end as result, name, left(detail, 160) as detail from t_results order by seq;
rollback;
