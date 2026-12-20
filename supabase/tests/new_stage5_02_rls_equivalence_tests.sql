-- PicklePro Stage 5 — behavioural fingerprint of the 22 optimised RLS policies.
-- Run BEFORE and AFTER new_stage5_02_rls_initplan.sql; the two outputs must be identical (diff). Rolled back; fixtures only inside.
-- Personas: 1 customer, 2 approved manufacturer, 3 approved supplier, 4 verification admin, 5 attacker, 6 supplier2, 7 super admin, anon.
begin;
create temp table fp (seq serial, persona text, chk text, val text);
grant all on fp to authenticated, anon; grant all on fp_seq_seq to authenticated, anon;
create function pg_temp.as_user(p text) returns void language plpgsql as $$
begin
  if p = 'anon' then perform set_config('request.jwt.claims','{"role":"anon"}',true); execute 'set local role anon';
  else perform set_config('request.jwt.claims', json_build_object('sub','11111111-0000-4000-8000-00000000000'||p,'role','authenticated')::text, true); execute 'set local role authenticated'; end if;
end $$;
create function pg_temp.root() returns void language plpgsql as $$ begin execute 'reset role'; perform set_config('request.jwt.claims', json_build_object('role','service_role')::text, true); end $$;

do $$
declare p text; t text; n bigint; s text; pid text;
  tabs text[] := array['customer_addresses','customer_cart_items','customer_complaints','customer_orders','customer_returns','customer_wishlist',
    'new_batch_allocations','new_customer_stock_notifications','new_inventory_movements','new_manufacturer_order_fulfillments','new_order_invoices',
    'new_order_status_history','new_payments','new_product_inventory','new_product_manufacturer_map','new_refunds','new_restock_alert_events',
    'new_support_tickets','new_taste_feedback','order_items'];
  personas text[] := array['1','2','3','4','5','6','7','anon'];
begin
  perform pg_temp.root();
  select id into pid from customer_products order by id limit 1;
  insert into customer_wishlist(user_id, product_id) values ('11111111-0000-4000-8000-000000000001', pid), ('11111111-0000-4000-8000-000000000005', pid);
  insert into new_support_tickets(user_id, category, subject) values
    ('11111111-0000-4000-8000-000000000001','ORDER','fp customer'), ('11111111-0000-4000-8000-000000000005','ORDER','fp attacker');
  insert into customer_orders(id,user_id,order_number,invoice_number,idempotency_key,payment_method,payment_status,address,address_snapshot,
    delivery_slot_date,delivery_slot_window,date_label,expected_date,items,subtotal,total,status)
  select 'fp_o_'||right(u::text,1), u,'FP'||right(u::text,1),'FPI'||right(u::text,1),'fp_k_'||right(u::text,1),'Cash on Delivery','PENDING','x','{}'::jsonb,
         current_date+2,'morning','t','t','[]'::jsonb,100,100,'NEW_ORDER'
  from unnest(array['11111111-0000-4000-8000-000000000001','11111111-0000-4000-8000-000000000005']::uuid[]) u;
  perform pg_temp.as_user('7');
  perform new_admin_assign_product(pid, '11111111-0000-4000-8000-000000000002'::uuid, 'fp', 'fp');
  perform pg_temp.root();
  insert into new_product_inventory(manufacturer_id, product_id, size_label) values ('11111111-0000-4000-8000-000000000002'::uuid, pid, 'fp');

  foreach p in array personas loop
    foreach t in array tabs loop
      perform pg_temp.as_user(p);
      begin execute format('select count(*) from public.%I', t) into n; s := n::text; exception when others then s := 'ERR '||sqlstate; end;
      perform pg_temp.root(); insert into fp(persona,chk,val) values (p, 'visible '||t, s);
    end loop;
    -- write-path (WITH CHECK) behaviour
    perform pg_temp.as_user(p);
    begin insert into customer_wishlist(user_id, product_id) values ('11111111-0000-4000-8000-000000000001', pid) on conflict do nothing; s := 'allowed'; exception when others then s := 'ERR '||sqlstate; end;
    perform pg_temp.root(); insert into fp(persona,chk,val) values (p, 'insert wishlist for customer1', s);
    perform pg_temp.as_user(p);
    begin insert into new_support_tickets(user_id, category, subject) values ('11111111-0000-4000-8000-000000000001','ORDER','fp subject ok'); s := 'allowed'; exception when others then s := 'ERR '||sqlstate; end;
    perform pg_temp.root(); insert into fp(persona,chk,val) values (p, 'insert ticket for customer1', s);
    perform pg_temp.as_user(p);
    begin delete from customer_wishlist where product_id = pid; get diagnostics n = row_count; s := n::text; exception when others then s := 'ERR '||sqlstate; end;
    perform pg_temp.root(); insert into fp(persona,chk,val) values (p, 'delete wishlist rows', s);
    perform pg_temp.root();
  end loop;
end $$;

select persona||' | '||chk||' | '||val from fp order by seq;
rollback;
