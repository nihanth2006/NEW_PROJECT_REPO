-- =============================================================================
-- PicklePro Customer Module · SQL-level RLS / integrity tests.
-- Runs entirely inside one transaction that is ROLLED BACK: nothing persists.
-- Uses the Phase 1 fixture users (customer ...0001, manufacturer ...0002, attacker ...0005).
-- Returns one row per check: (check_name, passed, detail).
-- =============================================================================
begin;

create temp table rls_results(check_name text, passed boolean, detail text) on commit drop;
grant all on rls_results to anon, authenticated;

-- ---------------------------------------------------------------- anon
set local role anon;
select set_config('request.jwt.claims', '{"role":"anon"}', true);
do $$ declare n int; begin
  select count(*) into n from customer_products;
  insert into rls_results values ('anon reads active catalogue', n > 0, n::text);
  begin
    select count(*) into n from customer_orders;
    insert into rls_results values ('anon sees no orders', n = 0, n::text);
  exception when insufficient_privilege then insert into rls_results values ('anon sees no orders', true, 'permission denied'); end;
  begin
    select count(*) into n from customer_addresses;
    insert into rls_results values ('anon sees no addresses', n = 0, n::text);
  exception when insufficient_privilege then insert into rls_results values ('anon sees no addresses', true, 'permission denied'); end;
  begin
    perform new_place_order('{"items":[{"productId":"prod-avakaya","sizeLabel":"500 g","quantity":1}]}'::jsonb);
    insert into rls_results values ('anon cannot place order', false, 'accepted');
  exception when others then insert into rls_results values ('anon cannot place order', true, sqlstate || ' ' || sqlerrm); end;
end $$;
reset role;

-- ------------------------------------------------------------ attacker
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-0000-4000-8000-000000000005","role":"authenticated"}', true);
do $$ declare n int; begin
  select count(*) into n from customer_orders where user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer orders', n = 0, n::text);
  select count(*) into n from order_items i join customer_orders o on o.id = i.order_id
   where o.user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer order items', n = 0, n::text);
  select count(*) into n from customer_addresses where user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer addresses', n = 0, n::text);
  select count(*) into n from customer_cart_items where user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer cart', n = 0, n::text);
  select count(*) into n from new_taste_feedback where customer_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer taste feedback', n = 0, n::text);
  select count(*) into n from new_support_tickets where user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer tickets', n = 0, n::text);
  select count(*) into n from notifications where user_id = '11111111-0000-4000-8000-000000000001';
  insert into rls_results values ('attacker cannot read customer notifications', n = 0, n::text);
  begin
    insert into customer_orders(id, user_id) values ('FAKE-RLS', '11111111-0000-4000-8000-000000000005');
    insert into rls_results values ('direct order insert blocked', false, 'inserted');
  exception when others then insert into rls_results values ('direct order insert blocked', true, sqlstate); end;
  begin
    update customer_orders set payment_status = 'PAID' where user_id = '11111111-0000-4000-8000-000000000005';
    get diagnostics n = row_count;
    insert into rls_results values ('client cannot mark own order PAID', n = 0, n::text);
  exception when others then insert into rls_results values ('client cannot mark own order PAID', true, sqlstate); end;
  begin
    perform new_mark_order_paid('order_x', 'pay_x', 100, 'card', 'client', true);
    insert into rls_results values ('client cannot call new_mark_order_paid', false, 'executed');
  exception when others then insert into rls_results values ('client cannot call new_mark_order_paid', true, sqlstate); end;
  begin
    perform new_manufacturer_taste_feedback();
    insert into rls_results values ('non-manufacturer cannot read manufacturer feedback view', false, 'executed');
  exception when others then insert into rls_results values ('non-manufacturer cannot read manufacturer feedback view', true, sqlstate); end;
  begin
    update customer_products set price = 1 where id = 'prod-avakaya';
    get diagnostics n = row_count;
    insert into rls_results values ('customer cannot change product prices', n = 0, n::text);
  exception when others then insert into rls_results values ('customer cannot change product prices', true, sqlstate); end;
end $$;
reset role;

-- ------------------------------------------------------------ customer
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-0000-4000-8000-000000000001","role":"authenticated"}', true);
do $$ declare n int; v jsonb; begin
  select count(*) into n from customer_orders;
  insert into rls_results values ('customer reads own orders only',
    not exists (select 1 from customer_orders where user_id <> '11111111-0000-4000-8000-000000000001'), n::text);
  begin
    insert into customer_addresses(user_id, id, label, line1) values ('11111111-0000-4000-8000-000000000005', 'rls-x', 'Home', 'someone else');
    insert into rls_results values ('customer cannot write another user address', false, 'inserted');
  exception when others then insert into rls_results values ('customer cannot write another user address', true, sqlstate); end;
  insert into customer_cart_items(user_id, product_id, size_label, quantity, unit_price)
    values ('11111111-0000-4000-8000-000000000001', 'prod-gongura', '1 kg', 1, 1)
    on conflict (user_id, product_id, size_label) do update set quantity = 1, unit_price = 1;
  select to_jsonb(c) into v from customer_cart_items c where user_id = '11111111-0000-4000-8000-000000000001' and product_id = 'prod-gongura' and size_label = '1 kg';
  insert into rls_results values ('cart price is server-repriced (1 kg gongura = 520)', (v->>'unit_price')::numeric = 520, v->>'unit_price');
  begin
    insert into new_support_tickets(user_id, category, subject) values ('11111111-0000-4000-8000-000000000001', 'BOGUS', 'abc');
    insert into rls_results values ('ticket category constrained', false, 'inserted');
  exception when others then insert into rls_results values ('ticket category constrained', true, sqlstate); end;
  begin
    update customer_profiles set preferred_language = 'zz' where id = '11111111-0000-4000-8000-000000000001';
    insert into rls_results values ('language constrained to supported codes', false, 'updated');
  exception when others then insert into rls_results values ('language constrained to supported codes', true, sqlstate); end;
end $$;
reset role;

-- -------------------------------------------------------- manufacturer
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-0000-4000-8000-000000000002","role":"authenticated"}', true);
do $$ declare n int; j jsonb; begin
  select count(*) into n from new_manufacturer_order_fulfillments where manufacturer_id <> '11111111-0000-4000-8000-000000000002';
  insert into rls_results values ('manufacturer sees only own fulfilments', n = 0, n::text);
  select count(*) into n from new_taste_feedback;
  insert into rls_results values ('manufacturer cannot read raw feedback (identity)', n = 0, n::text);
  j := new_manufacturer_taste_feedback();
  insert into rls_results values ('manufacturer feedback view is pseudonymous',
    position('11111111-0000-4000-8000-000000000001' in j::text) = 0, jsonb_array_length(j)::text || ' rows');
  begin
    update new_taste_feedback set written_comment = 'x';
    get diagnostics n = row_count;
    insert into rls_results values ('manufacturer cannot edit feedback', n = 0, n::text);
  exception when others then insert into rls_results values ('manufacturer cannot edit feedback', true, sqlstate); end;
end $$;
reset role;

-- -------------------------------------------------- structural checks
insert into rls_results
select 'RLS enabled on ' || c.relname, c.relrowsecurity, null
  from pg_class c join pg_namespace s on s.oid = c.relnamespace
 where s.nspname = 'public' and c.relkind = 'r'
   and c.relname in ('customer_products','customer_addresses','customer_cart_items','customer_wishlist','customer_orders',
                     'order_items','new_manufacturer_order_fulfillments','new_order_status_history','new_payments','new_refunds',
                     'new_razorpay_webhook_events','new_taste_feedback','new_taste_feedback_investigations','customer_returns',
                     'customer_complaints','new_support_tickets','new_customer_stock_notifications','notifications','new_delivery_slots');
insert into rls_results
select 'slot capacity CHECK present', exists (select 1 from pg_constraint where conrelid = 'public.new_delivery_slots'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%booked%capacity%'), null;
insert into rls_results
select 'one feedback per (customer, order, product)', exists (select 1 from pg_indexes where tablename = 'new_taste_feedback' and indexdef ilike '%unique%'), null;

select check_name, passed, detail from rls_results order by passed, check_name;
rollback;
