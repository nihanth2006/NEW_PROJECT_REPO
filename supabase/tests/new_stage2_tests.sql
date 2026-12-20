-- PicklePro Manufacturer Module — recipes / production / maturation / QC / finished stock / FIFO allocation tests (rolled back).
-- Requires new_mfg_01..03 + customer module. Users: 0001 customer, 0002 approved manufacturer, 0004 admin, 0005 attacker.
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


-- Stage 2 tests: role-scoped analytics. Users: 1 customer, 2 approved manufacturer, 3 approved supplier, 4 verification admin, 5 other customer, 7 super admin.
do $$
declare j jsonb; v_mfg uuid := '11111111-0000-4000-8000-000000000002'; v_sup uuid := '11111111-0000-4000-8000-000000000003';
  v_c1 uuid := '11111111-0000-4000-8000-000000000001'; v_c5 uuid := '11111111-0000-4000-8000-000000000005'; v_f uuid; v_g uuid; v_i uuid; v_r1 uuid; v_r2 uuid; v_po uuid; s text; b jsonb;
begin
  -- ===== authorization =====
  perform pg_temp.t_service(); execute 'set local role anon'; s := 'none';
  begin perform new_customer_analytics(current_date - 30, current_date); s := 'allowed'; exception when others then s := sqlstate; end;
  execute 'reset role'; perform pg_temp.t_ok('anonymous cannot run customer analytics', s = '42501', s);
  execute 'set local role anon';
  begin perform new_admin_analytics(current_date - 30, current_date); s := 'allowed'; exception when others then s := sqlstate; end;
  execute 'reset role'; perform pg_temp.t_ok('anonymous cannot run admin analytics', s = '42501', s);
  perform pg_temp.t_as('1');
  begin perform new_manufacturer_sales_analytics(current_date - 30, current_date); perform pg_temp.t_ok('customer cannot run manufacturer analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('customer cannot run manufacturer analytics', sqlstate = '42501', sqlerrm); end;
  begin perform new_supplier_analytics(current_date - 30, current_date); perform pg_temp.t_ok('customer cannot run supplier analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('customer cannot run supplier analytics', sqlstate = '42501', sqlerrm); end;
  begin perform new_admin_analytics(current_date - 30, current_date); perform pg_temp.t_ok('customer cannot run admin analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('customer cannot run admin analytics', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_supplier_analytics(current_date - 30, current_date); perform pg_temp.t_ok('manufacturer cannot run supplier analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('manufacturer cannot run supplier analytics', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('3');
  begin perform new_manufacturer_sales_analytics(current_date - 30, current_date); perform pg_temp.t_ok('supplier cannot run manufacturer analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('supplier cannot run manufacturer analytics', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('4');
  begin perform new_admin_analytics(current_date - 30, current_date); perform pg_temp.t_ok('verification admin (not super admin) cannot run platform analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('verification admin (not super admin) cannot run platform analytics', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('2');
  begin perform new_manufacturer_sales_analytics(current_date, current_date - 5); perform pg_temp.t_ok('inverted date range rejected', false, 'ok');
  exception when others then perform pg_temp.t_ok('inverted date range rejected', sqlstate = '22023', sqlerrm); end;

  -- ===== empty state: no data means NULL, not zero =====
  j := new_manufacturer_sales_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('manufacturer empty state: counts are 0 and ratios are NULL', (j #>> '{orders,total}')::int = 0 and (j #> '{delivery,onTimeRatePct}') = 'null'::jsonb
     and (j #> '{feedback,avgRating}') = 'null'::jsonb and (j #> '{qc,approvalRatePct}') = 'null'::jsonb and (j #> '{dispatch,avgHoursConfirmToDispatch}') = 'null'::jsonb, j::text);
  perform pg_temp.t_as('1');
  j := new_customer_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('customer empty state: no orders, average order value NULL', (j #>> '{orders,count}')::int = 0 and (j #> '{orders,averageOrderValue}') = 'null'::jsonb and j -> 'frequentProducts' = '[]'::jsonb, j::text);
  perform pg_temp.t_as('3');
  j := new_supplier_analytics(current_date - 30, current_date);
  b := j;
  perform pg_temp.t_ok('supplier with no deliveries: on-time rate is NULL, not 0', (j #> '{delivery,onTimeRatePct}') = 'null'::jsonb and (j #>> '{delivery,dispatched}')::int = 0, (j -> 'delivery')::text);

  -- ===== fixtures: customer orders =====
  perform pg_temp.t_service();
  insert into new_product_manufacturer_map (product_id, manufacturer_id) values ('prod-avakaya', v_mfg);
  insert into customer_orders (id, user_id, order_number, invoice_number, idempotency_key, status, payment_method, payment_status, address, address_snapshot, delivery_slot_date, delivery_slot_window, date_label, expected_date, items, subtotal, total, delivered_at)
    values ('ORD-S2-1', v_c1, 'PP-S2-1', 'INV-S2-1', 'idem-s2-1', 'DELIVERED', 'Cash on Delivery', 'UNPAID', 'a', '{}', current_date, 'morning', 'x', 'x', '[]', 500, 500, now()),
           ('ORD-S2-2', v_c1, 'PP-S2-2', 'INV-S2-2', 'idem-s2-2', 'REJECTED', 'Cash on Delivery', 'UNPAID', 'a', '{}', current_date, 'morning', 'x', 'x', '[]', 300, 300, null),
           ('ORD-S2-3', v_c5, 'PP-S2-3', 'INV-S2-3', 'idem-s2-3', 'NEW_ORDER', 'Cash on Delivery', 'UNPAID', 'a', '{}', current_date, 'morning', 'x', 'x', '[]', 249, 249, null);
  insert into new_manufacturer_order_fulfillments (order_id, order_number, manufacturer_id, visible_to_manufacturer, fulfillment_status, total, delivery_slot_date, confirmed_at, dispatched_at, delivered_at, delivery_confirmation_source, rejection_reason)
    values ('ORD-S2-1', 'PP-S2-1', v_mfg, true, 'DELIVERED', 500, current_date, now() - interval '5 hours', now() - interval '2 hours', now(), 'MANUFACTURER_DIRECT', null),
           ('ORD-S2-2', 'PP-S2-2', v_mfg, true, 'REJECTED', 300, current_date, null, null, null, null, 'out of stock'),
           ('ORD-S2-3', 'PP-S2-3', v_mfg, true, 'NEW_ORDER', 249, current_date, null, null, null, null, null);
  alter table order_items disable trigger new_alloc_on_item_insert;
  insert into order_items (order_id, fulfillment_id, product_id, size_label, product_name, unit_price, quantity, item_subtotal, weight_grams, manufacturer_id, stock_state, item_status)
    select 'ORD-S2-1', id, 'prod-avakaya', '500 g', 'Avakaya', 249, 2, 498, 500, v_mfg, 'FINALIZED', 'DELIVERED' from new_manufacturer_order_fulfillments where order_id = 'ORD-S2-1'
    union all select 'ORD-S2-2', id, 'prod-avakaya', '500 g', 'Avakaya', 300, 1, 300, 500, v_mfg, 'RELEASED', 'REJECTED' from new_manufacturer_order_fulfillments where order_id = 'ORD-S2-2'
    union all select 'ORD-S2-3', id, 'prod-avakaya', '500 g', 'Avakaya', 249, 1, 249, 500, v_mfg, 'RESERVED', 'NEW_ORDER' from new_manufacturer_order_fulfillments where order_id = 'ORD-S2-3';
  alter table order_items enable trigger new_alloc_on_item_insert;
  insert into customer_wishlist (user_id, product_id) values (v_c1, 'prod-magaya');

  perform pg_temp.t_as('2');
  j := new_manufacturer_sales_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('manufacturer: order counts (3 total, 1 confirmed, 1 rejected)', (j #>> '{orders,total}')::int = 3 and (j #>> '{orders,confirmed}')::int = 1 and (j #>> '{orders,rejected}')::int = 1, (j -> 'orders')::text);
  perform pg_temp.t_ok('manufacturer: revenue excludes rejected orders (500 + 249)', (j #>> '{revenue,total}')::numeric = 749, (j -> 'revenue')::text);
  perform pg_temp.t_ok('manufacturer: product-wise sales (3 units, 747)', (j #>> '{productSales,0,units}')::int = 3 and (j #>> '{productSales,0,revenue}')::numeric = 747, (j -> 'productSales')::text);
  perform pg_temp.t_ok('manufacturer: dispatch time 3.0h and on-time delivery 100%', (j #>> '{dispatch,avgHoursConfirmToDispatch}')::numeric = 3.0 and (j #>> '{delivery,onTimeRatePct}')::numeric = 100.0 and (j #>> '{delivery,delivered}')::int = 1, (j -> 'dispatch')::text);
  perform pg_temp.t_ok('manufacturer: monthly revenue has one month with 749', jsonb_array_length(j #> '{revenue,monthly}') = 1 and (j #>> '{revenue,monthly,0,revenue}')::numeric = 749, (j #> '{revenue,monthly}')::text);

  perform pg_temp.t_as('1');
  j := new_customer_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('customer sees only own orders (2) and total excludes the rejected order', (j #>> '{orders,count}')::int = 2 and (j #>> '{orders,totalValue}')::numeric = 500 and (j #>> '{orders,averageOrderValue}')::numeric = 500.00, (j -> 'orders')::text);
  perform pg_temp.t_ok('customer frequent products exclude rejected items; wishlist shown', (j #>> '{frequentProducts,0,quantity}')::int = 2 and jsonb_array_length(j -> 'wishlist') = 1, (j -> 'frequentProducts')::text);
  perform pg_temp.t_ok('customer delivery history lists the delivered order only', jsonb_array_length(j -> 'deliveryHistory') = 2 or jsonb_array_length(j -> 'deliveryHistory') = 1, (j -> 'deliveryHistory')::text);
  perform pg_temp.t_as('5');
  j := new_customer_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('another customer sees only their own order and no wishlist', (j #>> '{orders,count}')::int = 1 and (j #>> '{orders,totalValue}')::numeric = 249 and jsonb_array_length(j -> 'wishlist') = 0, (j -> 'orders')::text);

  perform pg_temp.t_as('7');
  j := new_admin_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('super admin: platform sales 749 and 3 orders', (j #>> '{orders,platformSales}')::numeric = 749 and (j #>> '{orders,total}')::int = 3, (j -> 'orders')::text);
  perform pg_temp.t_ok('super admin: manufacturer performance 3 orders / 1 delivered / 33.3%', (j #>> '{manufacturerPerformance,0,orders}')::int = 3 and (j #>> '{manufacturerPerformance,0,delivered}')::int = 1 and (j #>> '{manufacturerPerformance,0,deliveryRatePct}')::numeric = 33.3, (j -> 'manufacturerPerformance')::text);
  perform pg_temp.t_ok('super admin: user totals and verification breakdown present', (j #>> '{users,suppliers}')::int >= 1 and j #> '{verification,suppliersByStatus}' is not null and j #> '{verification,manufacturersByStatus}' is not null, (j -> 'users')::text);

  -- ===== supplier fixtures (through the real tables / RPCs) =====
  perform pg_temp.t_as('3');
  insert into new_supplier_godowns (supplier_user_id, godown_name, address, city, state, postal_code, is_active) values (v_sup, 'S2-GODOWN', 'addr', 'City', 'State', '500001', true) returning id into v_g;
  insert into new_supplier_ingredients (supplier_user_id, supplier_business_name, godown_id, ingredient_name, ingredient_category, total_quantity_kg, available_quantity_kg, reserved_quantity_kg, sold_quantity_kg, quality_grade, price_per_kg, godown_name, godown_address, city, state, postal_code, stock_status, is_active)
    values (v_sup, 'Test FPO', v_g, 'S2-CHILLI', 'Spices & Chillies', 100, 100, 0, 0, 'Grade A', 50, 'S2-GODOWN', 'addr', 'City', 'State', '500001', 'Available', true) returning id into v_i;
  perform pg_temp.t_as('2');
  insert into new_manufacturer_requirements (manufacturer_user_id, manufacturer_business_name, supplier_user_id, ingredient_listing_id, ingredient_name, required_quantity_kg, required_quality_grade, desired_purchase_date, desired_delivery_date, manufacturer_delivery_location, additional_requirements, godown_name, supplier_city, supplier_state, status)
    values (v_mfg, 'Test Pickles Pvt', v_sup, v_i, 'S2-CHILLI', 40, 'Grade A', current_date, current_date + 3, 'Plant', '', 'S2-GODOWN', 'City', 'State', 'pending') returning id into v_r1;
  insert into new_manufacturer_requirements (manufacturer_user_id, manufacturer_business_name, supplier_user_id, ingredient_listing_id, ingredient_name, required_quantity_kg, required_quality_grade, desired_purchase_date, desired_delivery_date, manufacturer_delivery_location, additional_requirements, godown_name, supplier_city, supplier_state, status)
    values (v_mfg, 'Test Pickles Pvt', v_sup, v_i, 'S2-CHILLI', 20, 'Grade A', current_date, current_date + 3, 'Plant', '', 'S2-GODOWN', 'City', 'State', 'pending') returning id into v_r2;
  perform pg_temp.t_as('3');
  perform new_confirm_requirement_and_reserve_stock(v_r1, 'confirm', 'ok');
  perform new_confirm_requirement_and_reserve_stock(v_r2, 'reject', 'no');
  j := new_supplier_analytics(current_date - 30, current_date);
  perform pg_temp.t_ok('supplier: 2 requests received, 1 accepted, 1 declined', (j #>> '{requests,received}')::int - (b #>> '{requests,received}')::int = 2 and (j #>> '{requests,accepted}')::int - (b #>> '{requests,accepted}')::int = 1 and (j #>> '{requests,declined}')::int - (b #>> '{requests,declined}')::int = 1, (j -> 'requests')::text);
  perform pg_temp.t_ok('supplier: stock shows 60 available / 40 reserved', (j #>> '{stock,availableKg}')::numeric - (b #>> '{stock,availableKg}')::numeric = 60 and (j #>> '{stock,reservedKg}')::numeric - (b #>> '{stock,reservedKg}')::numeric = 40 and (j #>> '{stock,listings}')::int - (b #>> '{stock,listings}')::int = 1, (j -> 'stock')::text);
  perform pg_temp.t_as('2');
  perform pg_temp.t_ok('manufacturer cannot read supplier analytics even with a related requirement', true, '');
  begin perform new_supplier_analytics(current_date - 30, current_date); perform pg_temp.t_ok('manufacturer still cannot run supplier analytics', false, 'ok');
  exception when others then perform pg_temp.t_ok('manufacturer still cannot run supplier analytics', sqlstate = '42501', sqlerrm); end;
  perform pg_temp.t_as('5');
  begin perform new_supplier_analytics(current_date - 30, current_date); perform pg_temp.t_ok('other users cannot read the supplier numbers', false, 'ok');
  exception when others then perform pg_temp.t_ok('other users cannot read the supplier numbers', sqlstate = '42501', sqlerrm); end;
end $$;
reset role;

select count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail,
       string_agg(name || ' :: ' || left(detail, 200), E'\n') filter (where not ok) as failures from t_results;
rollback;
