-- PicklePro · Stage 2 · role-scoped analytics (read-only RPCs over real rows).
-- STATUS: PROPOSED. Not applied to live Supabase. Apply only after explicit approval.
-- Depends on: new_stage1_01 (new_batch_preservation), new_mfg_01..07, new_customer_04/05.
-- Conventions
--  * Every function derives the caller from auth.uid(); no user id is accepted as input (no cross-account reads).
--  * Zero means "there are rows and the total is zero". A ratio or average with no underlying rows is NULL ("no data"), never 0.
--  * Amounts are rupees as stored; nothing is estimated or defaulted.

-- ---------------------------------------------------------------------
-- Manufacturer: customer-order, delivery, product, revenue, recipe, preservation, QC and feedback analytics
-- (purchasing / production / cost / stock sections stay in new_manufacturer_report)
-- ---------------------------------------------------------------------
create or replace function public.new_manufacturer_sales_analytics(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can view analytics.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;
  with f as (
    select * from public.new_manufacturer_order_fulfillments
     where manufacturer_id = v_uid and visible_to_manufacturer and created_at::date between p_from and p_to
  ), live as (select * from f where fulfillment_status not in ('REJECTED','CANCELLED'))
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'orders', jsonb_build_object(
      'total', (select count(*) from f),
      'byStatus', (select coalesce(jsonb_object_agg(fulfillment_status, c), '{}'::jsonb) from (select fulfillment_status, count(*) c from f group by 1) x),
      'confirmed', (select count(*) from f where confirmed_at is not null),
      'rejected', (select count(*) from f where fulfillment_status = 'REJECTED'),
      'cancelled', (select count(*) from f where fulfillment_status = 'CANCELLED')),
    'dispatch', jsonb_build_object(
      'dispatched', (select count(*) from f where dispatched_at is not null or picked_up_at is not null),
      'avgHoursConfirmToDispatch', (select round(avg(extract(epoch from (coalesce(dispatched_at, picked_up_at) - confirmed_at)) / 3600)::numeric, 1)
                                      from f where confirmed_at is not null and coalesce(dispatched_at, picked_up_at) is not null)),
    'delivery', jsonb_build_object(
      'delivered', (select count(*) from f where delivered_at is not null),
      'failed', (select count(*) from f where fulfillment_status = 'DELIVERY_FAILED'),
      'avgHoursDispatchToDelivery', (select round(avg(extract(epoch from (delivered_at - coalesce(dispatched_at, picked_up_at))) / 3600)::numeric, 1)
                                       from f where delivered_at is not null and coalesce(dispatched_at, picked_up_at) is not null),
      'onTimeRatePct', (select round(100.0 * count(*) filter (where delivered_at::date <= delivery_slot_date) / nullif(count(*), 0), 1)
                          from f where delivered_at is not null and delivery_slot_date is not null)),
    'revenue', jsonb_build_object(
      'total', (select coalesce(sum(total), 0) from live),
      'monthly', (select coalesce(jsonb_agg(jsonb_build_object('month', m, 'revenue', r, 'orders', c) order by m), '[]'::jsonb)
                    from (select to_char(date_trunc('month', created_at), 'YYYY-MM') m, sum(total) r, count(*) c from live group by 1) x)),
    'productSales', (select coalesce(jsonb_agg(jsonb_build_object('productId', product_id, 'productName', product_name, 'units', u, 'revenue', r) order by r desc), '[]'::jsonb)
                       from (select oi.product_id, max(oi.product_name) product_name, sum(oi.quantity) u, sum(oi.item_subtotal) r
                               from public.order_items oi join live on live.id = oi.fulfillment_id group by oi.product_id) x),
    'recipes', jsonb_build_object(
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_recipes where manufacturer_user_id = v_uid group by 1) x),
      'shelfLifeByStatus', (select coalesce(jsonb_object_agg(shelf_life_status, c), '{}'::jsonb) from (select shelf_life_status, count(*) c from public.new_recipes where manufacturer_user_id = v_uid group by 1) x)),
    'qc', jsonb_build_object(
      'approved', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'APPROVED' and created_at::date between p_from and p_to),
      'rejected', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'REJECTED' and created_at::date between p_from and p_to),
      'needsReview', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'NEEDS_REVIEW' and created_at::date between p_from and p_to),
      'approvalRatePct', (select round(100.0 * count(*) filter (where result = 'APPROVED') / nullif(count(*), 0), 1)
                            from public.new_quality_inspections where manufacturer_user_id = v_uid and created_at::date between p_from and p_to)),
    'preservation', jsonb_build_object(
      'preserving', (select count(*) from public.new_batch_preservation where manufacturer_user_id = v_uid and status = 'PRESERVING'),
      'maturationComplete', (select count(*) from public.new_batch_preservation where manufacturer_user_id = v_uid and status = 'MATURATION_COMPLETE')),
    'feedback', jsonb_build_object(
      'tasteResponses', (select count(*) from public.new_taste_feedback where manufacturer_id = v_uid and created_at::date between p_from and p_to),
      'avgRating', (select round(avg(overall_rating)::numeric, 2) from public.new_taste_feedback where manufacturer_id = v_uid and overall_rating is not null and created_at::date between p_from and p_to),
      'complaints', (select count(*) from public.customer_complaints c where c.created_at::date between p_from and p_to
                       and exists (select 1 from public.new_manufacturer_order_fulfillments x where x.order_id = c.order_id and x.manufacturer_id = v_uid)))
  ) into j;
  return j;
end; $$;

-- ---------------------------------------------------------------------
-- Supplier (own records only)
-- ---------------------------------------------------------------------
create or replace function public.new_supplier_analytics(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_supplier_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved suppliers can view analytics.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'requests', jsonb_build_object(
      'received', (select count(*) from public.new_manufacturer_requirements where supplier_user_id = v_uid and created_at::date between p_from and p_to),
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_manufacturer_requirements where supplier_user_id = v_uid and created_at::date between p_from and p_to group by 1) x),
      'accepted', (select count(*) from public.new_manufacturer_requirements where supplier_user_id = v_uid and status in ('confirmed','fulfilled') and created_at::date between p_from and p_to),
      'declined', (select count(*) from public.new_manufacturer_requirements where supplier_user_id = v_uid and status = 'rejected' and created_at::date between p_from and p_to)),
    'quotations', jsonb_build_object(
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_business_chat_quotations where supplier_user_id = v_uid and created_at::date between p_from and p_to group by 1) x),
      'pending', (select count(*) from public.new_business_chat_quotations where supplier_user_id = v_uid and status in ('Sent','Viewed','Negotiating'))),
    'purchaseOrders', jsonb_build_object(
      'count', (select count(*) from public.new_purchase_orders where supplier_user_id = v_uid and created_at::date between p_from and p_to and status <> 'CANCELLED'),
      'value', (select coalesce(sum(total_amount), 0) from public.new_purchase_orders where supplier_user_id = v_uid and created_at::date between p_from and p_to and status <> 'CANCELLED'),
      'paidValue', (select coalesce(sum(total_amount), 0) from public.new_purchase_orders where supplier_user_id = v_uid and payment_status = 'PAID' and created_at::date between p_from and p_to),
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_purchase_orders where supplier_user_id = v_uid and created_at::date between p_from and p_to group by 1) x)),
    'suppliedMaterials', (select coalesce(jsonb_agg(jsonb_build_object('material', material_name, 'unit', unit, 'delivered', d, 'accepted', a, 'rejected', r) order by a desc), '[]'::jsonb)
                            from (select material_name, unit, sum(delivered_quantity) d, sum(accepted_quantity) a, sum(rejected_quantity) r
                                    from public.new_material_receipts where supplier_user_id = v_uid and received_at::date between p_from and p_to group by 1, 2) x),
    'fulfilment', jsonb_build_object(
      'receipts', (select count(*) from public.new_material_receipts where supplier_user_id = v_uid and received_at::date between p_from and p_to),
      'acceptedRatePct', (select round(100.0 * sum(accepted_quantity) / nullif(sum(delivered_quantity), 0), 1) from public.new_material_receipts where supplier_user_id = v_uid and received_at::date between p_from and p_to),
      'discrepancies', (select count(*) from public.new_material_receipts where supplier_user_id = v_uid and has_discrepancy and received_at::date between p_from and p_to)),
    'delivery', jsonb_build_object(
      'dispatched', (select count(*) from public.new_purchase_orders where supplier_user_id = v_uid and dispatched_at is not null and created_at::date between p_from and p_to),
      'onTimeRatePct', (select round(100.0 * count(*) filter (where r.received_at::date <= po.expected_delivery_date) / nullif(count(*), 0), 1)
                          from public.new_material_receipts r join public.new_purchase_orders po on po.id = r.purchase_order_id
                         where r.supplier_user_id = v_uid and po.expected_delivery_date is not null and r.received_at::date between p_from and p_to)),
    'stock', jsonb_build_object(
      'listings', (select count(*) from public.new_supplier_ingredients where supplier_user_id = v_uid),
      'availableKg', (select sum(available_quantity_kg) from public.new_supplier_ingredients where supplier_user_id = v_uid and is_active),
      'reservedKg', (select sum(reserved_quantity_kg) from public.new_supplier_ingredients where supplier_user_id = v_uid),
      'soldOutListings', (select count(*) from public.new_supplier_ingredients where supplier_user_id = v_uid and (available_quantity_kg <= 0 or stock_status = 'Sold Out'))),
    'purchaseHistory', (select coalesce(jsonb_agg(jsonb_build_object('poNumber', po_number, 'manufacturer', manufacturer_name, 'material', material_name, 'quantity', quantity,
                          'unit', unit, 'totalAmount', total_amount, 'status', status, 'paymentStatus', payment_status, 'createdAt', created_at) order by created_at desc), '[]'::jsonb)
                          from (select * from public.new_purchase_orders where supplier_user_id = v_uid and created_at::date between p_from and p_to order by created_at desc limit 100) h)
  ) into j;
  return j;
end; $$;

-- ---------------------------------------------------------------------
-- Customer (own records only)
-- ---------------------------------------------------------------------
create or replace function public.new_customer_analytics(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;
  with o as (select * from public.customer_orders where user_id = v_uid and not awaiting_payment and created_at::date between p_from and p_to)
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'orders', jsonb_build_object(
      'count', (select count(*) from o),
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from o group by 1) x),
      'totalValue', (select coalesce(sum(total), 0) from o where status not in ('CANCELLED','REJECTED')),
      'paidValue', (select coalesce(sum(total), 0) from o where payment_status = 'PAID'),
      'averageOrderValue', (select round(avg(total)::numeric, 2) from o where status not in ('CANCELLED','REJECTED'))),
    'frequentProducts', (select coalesce(jsonb_agg(jsonb_build_object('productId', product_id, 'productName', product_name, 'quantity', q, 'orders', n) order by q desc), '[]'::jsonb)
                           from (select oi.product_id, max(oi.product_name) product_name, sum(oi.quantity) q, count(distinct oi.order_id) n
                                   from public.order_items oi join o on o.id = oi.order_id where oi.item_status not in ('REJECTED','CANCELLED') or oi.item_status is null
                                  group by oi.product_id order by sum(oi.quantity) desc limit 10) x),
    'wishlist', (select coalesce(jsonb_agg(jsonb_build_object('productId', w.product_id, 'productName', p.name, 'addedAt', w.created_at) order by w.created_at desc), '[]'::jsonb)
                   from public.customer_wishlist w left join public.customer_products p on p.id = w.product_id where w.user_id = v_uid),
    'deliveryHistory', (select coalesce(jsonb_agg(jsonb_build_object('orderNumber', order_number, 'status', status, 'deliveredAt', delivered_at, 'expected', expected_date) order by created_at desc), '[]'::jsonb)
                          from (select * from o where delivered_at is not null or status in ('DELIVERED','DELIVERY_FAILED','RETURNED') order by created_at desc limit 50) d),
    'tasteProfile', (select taste_profile from public.customer_profiles where id = v_uid),
    'complaints', jsonb_build_object(
      'count', (select count(*) from public.customer_complaints where user_id = v_uid and created_at::date between p_from and p_to),
      'byStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.customer_complaints where user_id = v_uid and created_at::date between p_from and p_to group by 1) x)),
    'tasteFeedbackSubmitted', (select count(*) from public.new_taste_feedback where customer_id = v_uid and created_at::date between p_from and p_to)
  ) into j;
  return j;
end; $$;

-- ---------------------------------------------------------------------
-- Super Admin (platform-wide; verification admins are not enough)
-- ---------------------------------------------------------------------
create or replace function public.new_admin_analytics(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if not public.is_super_admin() then raise exception 'Only a Super Admin can view platform analytics.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;
  with f as (select * from public.new_manufacturer_order_fulfillments where visible_to_manufacturer and created_at::date between p_from and p_to),
       live as (select * from f where fulfillment_status not in ('REJECTED','CANCELLED'))
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'users', jsonb_build_object(
      'customers', (select count(*) from public.customer_profiles where coalesce(role, 'customer') = 'customer'),
      'suppliers', (select count(*) from public.supplier_profiles),
      'manufacturers', (select count(*) from public.manufacturer_profiles)),
    'verification', jsonb_build_object(
      'suppliersByStatus', (select coalesce(jsonb_object_agg(verification_status, c), '{}'::jsonb) from (select verification_status, count(*) c from public.supplier_profiles group by 1) x),
      'manufacturersByStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.manufacturer_profiles group by 1) x)),
    'orders', jsonb_build_object(
      'total', (select count(*) from public.customer_orders where not awaiting_payment and created_at::date between p_from and p_to),
      'platformSales', (select coalesce(sum(total), 0) from live),
      'paidValue', (select coalesce(sum(total), 0) from public.customer_orders where payment_status = 'PAID' and created_at::date between p_from and p_to)),
    'manufacturerPerformance', (select coalesce(jsonb_agg(jsonb_build_object('manufacturerId', manufacturer_id, 'name', n, 'orders', o, 'delivered', d, 'rejected', r, 'revenue', rev,
                                  'deliveryRatePct', round(100.0 * d / nullif(o, 0), 1)) order by rev desc), '[]'::jsonb)
                                  from (select f.manufacturer_id, max(coalesce(mp.company_name, f.manufacturer_name)) n, count(*) o, count(*) filter (where delivered_at is not null) d,
                                               count(*) filter (where fulfillment_status = 'REJECTED') r,
                                               coalesce(sum(total) filter (where fulfillment_status not in ('REJECTED','CANCELLED')), 0) rev
                                          from f left join public.manufacturer_profiles mp on mp.id = f.manufacturer_id where f.manufacturer_id is not null group by f.manufacturer_id) x),
    'supplierPerformance', (select coalesce(jsonb_agg(jsonb_build_object('supplierId', supplier_user_id, 'name', n, 'purchaseOrders', c, 'value', v) order by v desc), '[]'::jsonb)
                              from (select supplier_user_id, max(supplier_name) n, count(*) c, coalesce(sum(total_amount), 0) v
                                      from public.new_purchase_orders where created_at::date between p_from and p_to and status <> 'CANCELLED' group by supplier_user_id) x),
    'productPerformance', (select coalesce(jsonb_agg(jsonb_build_object('productId', product_id, 'productName', pn, 'units', u, 'revenue', r) order by r desc), '[]'::jsonb)
                             from (select oi.product_id, max(oi.product_name) pn, sum(oi.quantity) u, sum(oi.item_subtotal) r
                                     from public.order_items oi join live on live.id = oi.fulfillment_id group by oi.product_id order by sum(oi.item_subtotal) desc limit 25) x),
    'pendingVerification', jsonb_build_object(
      'suppliers', (select count(*) from public.supplier_profiles where verification_status not in ('APPROVED','REJECTED','SUSPENDED','DRAFT')),
      'manufacturers', (select count(*) from public.manufacturer_profiles where status not in ('APPROVED','REJECTED','SUSPENDED','DRAFT'))),
    'operations', jsonb_build_object(
      'adminActions', (select count(*) from public.new_admin_action_audit_logs where created_at::date between p_from and p_to),
      'productionBatches', (select count(*) from public.new_production_batches where production_date between p_from and p_to),
      'purchaseOrders', (select count(*) from public.new_purchase_orders where created_at::date between p_from and p_to),
      'supplierRequests', (select count(*) from public.new_manufacturer_requirements where created_at::date between p_from and p_to),
      'complaints', (select count(*) from public.customer_complaints where created_at::date between p_from and p_to),
      'recipesByStatus', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_recipes group by 1) x))
  ) into j;
  return j;
end; $$;

revoke all on function public.new_manufacturer_sales_analytics(date, date) from public, anon;
revoke all on function public.new_supplier_analytics(date, date) from public, anon;
revoke all on function public.new_customer_analytics(date, date) from public, anon;
revoke all on function public.new_admin_analytics(date, date) from public, anon;
grant execute on function public.new_manufacturer_sales_analytics(date, date) to authenticated;
grant execute on function public.new_supplier_analytics(date, date) to authenticated;
grant execute on function public.new_customer_analytics(date, date) to authenticated;
grant execute on function public.new_admin_analytics(date, date) to authenticated;

-- ROLLBACK (manual):
--   drop function public.new_manufacturer_sales_analytics(date, date); drop function public.new_supplier_analytics(date, date);
--   drop function public.new_customer_analytics(date, date); drop function public.new_admin_analytics(date, date);
