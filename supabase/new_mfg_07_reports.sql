-- Manufacturer report: one server-side summary for a date range. Real rows only; nothing is estimated.
create or replace function public.new_manufacturer_report(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can view reports.' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a valid date range.' using errcode = '22023'; end if;
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'purchasing', jsonb_build_object(
      'poCount', (select count(*) from public.new_purchase_orders where manufacturer_user_id = v_uid and created_at::date between p_from and p_to and status <> 'CANCELLED'),
      'orderedValue', (select coalesce(sum(total_amount), 0) from public.new_purchase_orders where manufacturer_user_id = v_uid and created_at::date between p_from and p_to and status <> 'CANCELLED'),
      'paidValue', (select coalesce(sum(total_amount), 0) from public.new_purchase_orders where manufacturer_user_id = v_uid and payment_status = 'PAID' and created_at::date between p_from and p_to),
      'bySupplier', (select coalesce(jsonb_agg(x order by (x ->> 'value')::numeric desc), '[]'::jsonb) from (
        select jsonb_build_object('supplier', supplier_name, 'orders', count(*), 'value', sum(total_amount)) x
          from public.new_purchase_orders where manufacturer_user_id = v_uid and created_at::date between p_from and p_to and status <> 'CANCELLED' group by supplier_name) s)),
    'receiving', jsonb_build_object(
      'receipts', (select count(*) from public.new_material_receipts where manufacturer_user_id = v_uid and received_at::date between p_from and p_to),
      'delivered', (select coalesce(sum(delivered_quantity), 0) from public.new_material_receipts where manufacturer_user_id = v_uid and received_at::date between p_from and p_to),
      'accepted', (select coalesce(sum(accepted_quantity), 0) from public.new_material_receipts where manufacturer_user_id = v_uid and received_at::date between p_from and p_to),
      'rejected', (select coalesce(sum(rejected_quantity), 0) from public.new_material_receipts where manufacturer_user_id = v_uid and received_at::date between p_from and p_to)),
    'production', jsonb_build_object(
      'batches', (select count(*) from public.new_production_batches where manufacturer_user_id = v_uid and production_date between p_from and p_to),
      'plannedKg', (select coalesce(sum(planned_output_kg), 0) from public.new_production_batches where manufacturer_user_id = v_uid and production_date between p_from and p_to),
      'producedKg', (select coalesce(sum(produced_kg), 0) from public.new_production_batches where manufacturer_user_id = v_uid and production_date between p_from and p_to),
      'wastageKg', (select coalesce(sum(wastage_kg), 0) from public.new_production_batches where manufacturer_user_id = v_uid and production_date between p_from and p_to and produced_kg is not null)),
    'quality', jsonb_build_object(
      'approved', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'APPROVED' and created_at::date between p_from and p_to),
      'rejected', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'REJECTED' and created_at::date between p_from and p_to),
      'needsReview', (select count(*) from public.new_quality_inspections where manufacturer_user_id = v_uid and result = 'NEEDS_REVIEW' and created_at::date between p_from and p_to)),
    'cost', (select coalesce(jsonb_agg(jsonb_build_object('batchCode', batch_code, 'productName', product_name, 'producedKg', produced_kg,
        'cogsTotal', cogs_total, 'cogsPerKg', cogs_per_kg, 'grossMarginPct', gross_margin_pct, 'materialCostComplete', material_cost_complete) order by created_at), '[]'::jsonb)
        from public.new_batch_cost_statements where manufacturer_user_id = v_uid and created_at::date between p_from and p_to),
    'sales', jsonb_build_object(
      'verifiedRevenue', (select coalesce(sum(total_amount), 0) from public.new_sales_records where manufacturer_user_id = v_uid and status = 'VERIFIED' and sale_date between p_from and p_to),
      'verifiedRecords', (select count(*) from public.new_sales_records where manufacturer_user_id = v_uid and status = 'VERIFIED' and sale_date between p_from and p_to),
      'pendingVerification', (select count(*) from public.new_sales_records where manufacturer_user_id = v_uid and status = 'PENDING_VERIFICATION')),
    'outlets', jsonb_build_object(
      'orders', (select count(*) from public.new_outlet_orders where manufacturer_user_id = v_uid and status <> 'CANCELLED' and created_at::date between p_from and p_to),
      'jars', (select coalesce(sum(jars), 0) from public.new_outlet_orders where manufacturer_user_id = v_uid and status <> 'CANCELLED' and created_at::date between p_from and p_to),
      'value', (select coalesce(sum(total_amount), 0) from public.new_outlet_orders where manufacturer_user_id = v_uid and status <> 'CANCELLED' and created_at::date between p_from and p_to)),
    'stock', jsonb_build_object(
      'sellableJars', (select coalesce(sum(jars_remaining), 0) from public.new_finished_batch_stock where manufacturer_user_id = v_uid and status = 'ELIGIBLE' and expiry_date > current_date),
      'expiredOrRecalledJars', (select coalesce(sum(jars_remaining), 0) from public.new_finished_batch_stock where manufacturer_user_id = v_uid and (status <> 'ELIGIBLE' or expiry_date <= current_date)))
  ) into j;
  return j;
end; $$;
revoke all on function public.new_manufacturer_report(date, date) from public, anon;
grant execute on function public.new_manufacturer_report(date, date) to authenticated;
