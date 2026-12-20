-- PicklePro supplier module, migration 06 (additive, non-destructive; replaces one function body in place).
-- Invoices bill what the manufacturer accepted: once material has been received and inspected, the invoice quantity
-- is the accepted quantity (rejected quantity is not billed). Before any receipt the ordered quantity is billed.
-- An inspection that accepted nothing cannot be invoiced. One invoice per purchase order (unchanged).
create or replace function public.new_supplier_generate_invoice(p_purchase_order_id uuid, p_tax_rate numeric, p_due_date date default null::date, p_notes text default ''::text)
 returns public.new_supplier_invoices
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); inv public.new_supplier_invoices%rowtype;
        v_tax numeric(14,2); v_sub numeric(14,2); v_due date; v_prev text; v_qty numeric;
begin
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  select * into inv from public.new_supplier_invoices where purchase_order_id = p.id;
  if found then return inv; end if;
  if p.status in ('AWAITING_PAYMENT','CANCELLED') then
    raise exception 'An invoice can only be generated for a confirmed purchase order (status is %).', p.status;
  end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 then raise exception 'Enter the applicable tax rate (0 if none).'; end if;
  if coalesce(p.received_quantity, 0) > 0 then
    v_qty := coalesce(p.accepted_quantity, 0);
    if v_qty <= 0 then raise exception 'Nothing was accepted at inspection, so there is nothing to invoice.' using errcode = '22023'; end if;
  else
    v_qty := p.quantity;
  end if;
  v_sub := round(v_qty * p.price_per_unit, 2);
  v_tax := round(v_sub * p_tax_rate / 100, 2);
  v_due := coalesce(p_due_date, current_date + coalesce(p.credit_days, 0));
  v_prev := public.new_mfg_begin_internal();
  insert into public.new_supplier_invoices (purchase_order_id, supplier_user_id, manufacturer_user_id, material_name, quantity,
    unit, price_per_unit, subtotal, tax_rate, tax_amount, total_amount, due_date, notes)
  values (p.id, v_uid, p.manufacturer_user_id, p.material_name, v_qty, p.unit, p.price_per_unit, v_sub, p_tax_rate, v_tax,
    v_sub + v_tax, v_due, left(coalesce(p_notes, ''), 500))
  returning * into inv;
  perform public.new_notify(p.manufacturer_user_id, 'manufacturer', 'INVOICE', 'Invoice ' || inv.invoice_number,
    p.material_name || ' · Rs. ' || inv.total_amount || ' · due ' || inv.due_date, 'receipt-outline',
    '/manufacturer/newPurchaseOrders', null, 'inv:' || inv.id);
  perform public.new_supplier_audit(v_uid, 'INVOICE_GENERATED', null, inv.invoice_number, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return inv;
end; $function$;
