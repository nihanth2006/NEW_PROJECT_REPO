-- Run after supabase/tests/new_customer_e2e.mjs. The suite already sets test stock to 0 and removes the
-- product→manufacturer mappings; unmapping deliberately keeps the last maker label, so restore it here.
-- Test orders/returns/feedback/tickets stay as records of the fixture customer (never deleted).
update public.customer_products p set maker = 'PicklePro Marketplace'
 where p.id in ('prod-avakaya','prod-gongura')
   and not exists (select 1 from public.new_product_manufacturer_map m where m.product_id = p.id);
select id, maker, available_jars, is_available from public.customer_products where id in ('prod-avakaya','prod-gongura');
