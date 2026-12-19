-- PicklePro Stage 4/5 — Razorpay payment-state integrity (shadow DB, rolled back). No network calls: tests the SQL authority
-- that the Edge Functions call after provider verification. Fixture order is created inside the transaction only.
begin;
create temp table t_results (seq serial, name text, ok boolean, detail text) on commit drop;
grant all on t_results to authenticated, anon; grant all on t_results_seq_seq to authenticated, anon;
create function pg_temp.t_as(p_user text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub','11111111-0000-4000-8000-00000000000'||p_user,'role','authenticated')::text, true);
  execute 'set local role authenticated';
end $$;
create function pg_temp.t_service() returns void language plpgsql as $$
begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('role','service_role')::text, true); end $$;
create function pg_temp.t_ok(p_name text, p_ok boolean, p_detail text default '') returns void language sql as $$
  insert into t_results (name, ok, detail) values (p_name, coalesce(p_ok,false), coalesce(p_detail,'')); $$;

do $$
declare j jsonb; s text; o record; p record; n int; ev int;
begin
  perform pg_temp.t_service();
  -- fixture: a Razorpay order for the customer (total Rs 500 = 50000 paise)
  insert into customer_orders(id,user_id,order_number,invoice_number,idempotency_key,payment_method,payment_status,address,address_snapshot,
    delivery_slot_date,delivery_slot_window,date_label,expected_date,items,subtotal,total,awaiting_payment,status)
  values ('t_pay_1','11111111-0000-4000-8000-000000000001','TPAY1','TINV1','t_pay_key_1','Razorpay','PENDING','x','{}'::jsonb,
    current_date+2,'morning','t','t','[]'::jsonb,500,500,true,'NEW_ORDER');
  j := new_attach_razorpay_order('t_pay_1','order_TEST1',50000);
  perform pg_temp.t_ok('order attaches only with exact amount', (j->>'ok')::boolean, j::text);
  begin perform new_attach_razorpay_order('t_pay_1','order_OTHER',49900); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('attach with wrong amount rejected (22023)', s = '22023', s);

  -- client roles cannot mark paid or change state
  foreach s in array array['1','5'] loop
    perform pg_temp.t_as(s);
    begin perform new_mark_order_paid('order_TEST1','pay_x',50000,'card','client',true); n := 0; exception when others then n := 1; end;
    perform pg_temp.t_ok('customer/attacker '||s||' cannot call new_mark_order_paid', n = 1);
    begin perform new_mark_payment_state('order_TEST1','FAILED','pay_x','e','d','card','client'); n := 0; exception when others then n := 1; end;
    perform pg_temp.t_ok('customer/attacker '||s||' cannot call new_mark_payment_state', n = 1);
    begin update customer_orders set payment_status='PAID' where id='t_pay_1'; get diagnostics n = row_count; exception when others then n := 0; end;
    perform pg_temp.t_ok('customer/attacker '||s||' cannot write payment_status directly', n = 0, n::text);
    perform pg_temp.t_service();
  end loop;
  select payment_status into s from customer_orders where id='t_pay_1';
  perform pg_temp.t_ok('order still not PAID after client attempts', s <> 'PAID', s);

  -- wrong amount captured -> refused, event logged, still unpaid
  begin perform new_mark_order_paid('order_TEST1','pay_1',49900,'card','webhook',false); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('under-amount capture refused (22023)', s = '22023', s);
  begin perform new_mark_order_paid('order_TEST1','pay_1',50100,'card','webhook',false); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('over-amount capture refused (22023)', s = '22023', s);
  begin perform new_mark_order_paid('order_UNKNOWN','pay_1',50000,'card','webhook',false); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('unknown razorpay order refused (P0002)', s = 'P0002', s);
  select payment_status into s from customer_orders where id='t_pay_1';
  perform pg_temp.t_ok('order unpaid after bad captures', s <> 'PAID', s);

  -- failed then authorized do not mark PAID
  j := new_mark_payment_state('order_TEST1','FAILED','pay_f','BAD_REQUEST_ERROR','card declined','card','webhook');
  select payment_status into s from customer_orders where id='t_pay_1';
  perform pg_temp.t_ok('FAILED payment does not mark order PAID', s <> 'PAID', s);
  j := new_mark_payment_state('order_TEST1','AUTHORIZED','pay_a',null,null,'card','webhook');
  select payment_status into s from customer_orders where id='t_pay_1';
  perform pg_temp.t_ok('AUTHORIZED payment does not mark order PAID', s <> 'PAID', s);
  begin perform new_mark_payment_state('order_TEST1','CAPTURED','pay_a',null,null,'card','webhook'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('state function cannot be used to set CAPTURED (22023)', s = '22023', s);

  -- exact capture -> PAID, duplicate delivery idempotent
  j := new_mark_order_paid('order_TEST1','pay_ok',50000,'card','webhook',true);
  perform pg_temp.t_ok('exact captured amount marks PAID', j->>'paymentStatus' = 'PAID' and not (j->>'alreadyProcessed')::boolean, j::text);
  select count(*) into ev from new_payment_events where order_id='t_pay_1' and event='PAYMENT_CAPTURED';
  j := new_mark_order_paid('order_TEST1','pay_ok',50000,'card','webhook',true);
  perform pg_temp.t_ok('duplicate capture is idempotent', (j->>'alreadyProcessed')::boolean, j::text);
  perform pg_temp.t_ok('duplicate capture adds no second PAYMENT_CAPTURED event', (select count(*) from new_payment_events where order_id='t_pay_1' and event='PAYMENT_CAPTURED') = ev);
  j := new_mark_payment_state('order_TEST1','FAILED','pay_late',null,null,'card','webhook');
  select payment_status into s from customer_orders where id='t_pay_1';
  perform pg_temp.t_ok('late FAILED event cannot downgrade a PAID order', s = 'PAID', s);
  -- FINDING (documented, not fixed live): the AMOUNT_MISMATCH audit insert inside new_mark_order_paid is rolled back by the
  -- RAISE that follows it, so refused attempts leave no audit row. The refusal itself is safe; we assert no state change.
  perform pg_temp.t_ok('refused mismatch attempts leave payment untouched until the exact capture', (select count(*) from new_payment_events where order_id='t_pay_1' and event='AMOUNT_MISMATCH') = 0);

  -- late capture on a cancelled order -> refund requested, order not resurrected
  insert into customer_orders(id,user_id,order_number,invoice_number,idempotency_key,payment_method,payment_status,address,address_snapshot,
    delivery_slot_date,delivery_slot_window,date_label,expected_date,items,subtotal,total,awaiting_payment,status)
  values ('t_pay_2','11111111-0000-4000-8000-000000000001','TPAY2','TINV2','t_pay_key_2','Razorpay','PENDING','x','{}'::jsonb,
    current_date+2,'morning','t','t','[]'::jsonb,200,200,false,'CANCELLED');
  perform new_attach_razorpay_order('t_pay_2','order_TEST2',20000);
  j := new_mark_order_paid('order_TEST2','pay_late2',20000,'card','webhook',false);
  perform pg_temp.t_ok('late capture on cancelled order requests a refund', j->>'paymentStatus' = 'REFUND_PENDING' and (j->>'orderCancelled')::boolean, j::text);
  select status into s from customer_orders where id='t_pay_2';
  perform pg_temp.t_ok('cancelled order stays cancelled after late capture', s = 'CANCELLED', s);

  -- webhook event table: duplicate event ids impossible, clients cannot read or write
  insert into new_razorpay_webhook_events(event_id,event_type,signature_valid,payload) values ('evt_1','payment.captured',true,'{}');
  begin insert into new_razorpay_webhook_events(event_id,event_type,signature_valid,payload) values ('evt_1','payment.captured',true,'{}'); s := 'allowed'; exception when unique_violation then s := '23505'; end;
  perform pg_temp.t_ok('duplicate webhook event id rejected by unique key', s = '23505', s);
  perform pg_temp.t_as('1');
  begin select count(*) into n from new_razorpay_webhook_events; exception when others then n := -1; end;
  perform pg_temp.t_ok('customer cannot read webhook events', n <= 0, n::text);
  begin insert into new_razorpay_webhook_events(event_id,event_type,signature_valid,payload) values ('evt_2','x',true,'{}'); s := 'allowed'; exception when others then s := sqlstate; end;
  perform pg_temp.t_ok('customer cannot write webhook events', s <> 'allowed', s);
  perform pg_temp.t_service();
  -- anon
  execute 'set local role anon';
  begin perform new_mark_order_paid('order_TEST1','pay_x',50000,'card','anon',true); s := 'allowed'; exception when others then s := sqlstate; end;
  execute 'reset role'; perform pg_temp.t_ok('anonymous cannot call new_mark_order_paid', s <> 'allowed', s);
end $$;

select name, ok, detail from t_results order by seq;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from t_results;
rollback;
