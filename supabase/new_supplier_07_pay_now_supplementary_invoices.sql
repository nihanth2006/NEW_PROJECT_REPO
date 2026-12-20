-- PicklePro migration 07 (additive; no table, bucket or data is dropped or deleted).
-- 1. Manufacturer "Pay Now" on an accepted quotation's purchase order (Razorpay TEST mode via new-b2b-payments).
-- 2. Supplementary invoices: an invoice bills only accepted quantity that is not already billed; the original invoice
--    is never changed. A database trigger enforces "billed <= accepted" under a purchase-order row lock.
-- 3. Receivables view: a purchase order's verified payment is allocated across its invoices (no double counting).
-- 4. manufacturer_products: the table the manufacturer repository already reads/writes (owner-only RLS).

-- 1. Pay Now ---------------------------------------------------------------------------------------------------
alter table public.new_supplier_payment_history drop constraint if exists new_supplier_payment_history_event_source_check;
alter table public.new_supplier_payment_history add constraint new_supplier_payment_history_event_source_check
  check (event_source = any (array['supplier_request','checkout_verify','status_reconcile','razorpay_webhook','supplier_cancel','system','manufacturer_pay_now']));

-- Opens a payment for the purchase order on behalf of its buying manufacturer. Called only by the new-b2b-payments
-- Edge Function (service role) after it created the Razorpay order for the amount returned by new_b2b_payment_check.
create or replace function public.new_b2b_payment_open_by_manufacturer(
  p_purchase_order_id uuid, p_manufacturer_user_id uuid, p_razorpay_order_id text, p_mode text)
returns public.new_supplier_payment_requests
language plpgsql security definer set search_path = '' as $$
declare v_prev_int text; p public.new_purchase_orders%rowtype; v_chk jsonb; r public.new_supplier_payment_requests%rowtype; v_msg text;
begin
  v_prev_int := public.new_mfg_begin_internal();
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.manufacturer_user_id <> p_manufacturer_user_id then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  v_chk := public.new_b2b_payment_check(p.id, p.supplier_user_id);
  if not (v_chk ->> 'ok')::boolean then raise exception '%', v_chk ->> 'error' using errcode = 'P0001'; end if;
  if p.conversation_id is null then raise exception 'Purchase order has no chat conversation.'; end if;
  insert into public.new_supplier_payment_requests (conversation_id, purchase_order_id, supplier_user_id, supplier_name,
    manufacturer_user_id, manufacturer_name, product_name, quantity, unit, agreed_amount_inr, amount_paise, description,
    remarks, razorpay_mode, razorpay_order_id, status, expires_at)
  values (p.conversation_id, p.id, p.supplier_user_id, p.supplier_name, p.manufacturer_user_id, p.manufacturer_name,
    p.material_name, p.quantity, p.unit, p.total_amount, (round(p.total_amount * 100))::bigint,
    left('Payment for ' || p.po_number, 255), null,
    case when p_mode = 'live' then 'live' else 'test' end, p_razorpay_order_id, 'CREATED', now() + interval '1 day')
  returning * into r;
  insert into public.new_business_messages (id, conversation_id, sender_id, sender_role, message_type, content, metadata)
  values ('x', p.conversation_id, p.manufacturer_user_id, 'manufacturer', 'payment_request',
    'Payment started: Rs. ' || p.total_amount || ' for ' || p.po_number,
    jsonb_build_object('cardType', 'payment_request', 'paymentRequestId', r.id, 'purchaseOrderId', p.id,
      'poNumber', p.po_number, 'amountInr', p.total_amount, 'initiatedBy', 'manufacturer'))
  returning id into v_msg;
  update public.new_supplier_payment_requests set chat_message_id = v_msg where id = r.id returning * into r;
  insert into public.new_supplier_payment_history (payment_request_id, purchase_order_id, conversation_id, supplier_user_id,
    manufacturer_user_id, amount_inr, amount_paise, razorpay_order_id, payment_status, event_source)
  values (r.id, r.purchase_order_id, r.conversation_id, r.supplier_user_id, r.manufacturer_user_id, r.agreed_amount_inr,
    r.amount_paise, r.razorpay_order_id, 'CREATED', 'manufacturer_pay_now');
  perform public.new_mfg_end_internal(v_prev_int);
  return r;
end; $$;
revoke all on function public.new_b2b_payment_open_by_manufacturer(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.new_b2b_payment_open_by_manufacturer(uuid, uuid, text, text) to service_role;

-- 2. Supplementary invoices ---------------------------------------------------------------------------------------
alter table public.new_supplier_invoices add column if not exists invoice_kind text not null default 'ORIGINAL';
alter table public.new_supplier_invoices add column if not exists parent_invoice_id uuid references public.new_supplier_invoices(id) on delete restrict;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'new_supplier_invoices_kind_check') then
    alter table public.new_supplier_invoices add constraint new_supplier_invoices_kind_check
      check ((invoice_kind = 'ORIGINAL' and parent_invoice_id is null) or (invoice_kind = 'SUPPLEMENTARY' and parent_invoice_id is not null));
  end if;
end $$;
-- One ORIGINAL invoice per purchase order (replaces the old one-invoice-per-order unique constraint).
create unique index if not exists new_supplier_invoices_one_original_per_po
  on public.new_supplier_invoices (purchase_order_id) where invoice_kind = 'ORIGINAL';
alter table public.new_supplier_invoices drop constraint if exists new_supplier_invoices_purchase_order_id_key;

-- Defence in depth: whatever inserts an invoice, billed quantity may never exceed the accepted quantity.
create or replace function public.new_supplier_invoice_billing_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.new_purchase_orders%rowtype; v_billed numeric;
begin
  select * into p from public.new_purchase_orders where id = new.purchase_order_id for update;
  if not found then raise exception 'Purchase order not found.'; end if;
  if coalesce(p.received_quantity, 0) <= 0 then
    raise exception 'An invoice can be issued only after the manufacturer has inspected the delivery.' using errcode = '22023';
  end if;
  select coalesce(sum(quantity), 0) into v_billed from public.new_supplier_invoices
   where purchase_order_id = new.purchase_order_id and status <> 'CANCELLED' and id <> new.id;
  if v_billed + new.quantity > p.accepted_quantity then
    raise exception 'Invoice would bill % % but only % % accepted is unbilled.', new.quantity, p.unit, greatest(p.accepted_quantity - v_billed, 0), p.unit
      using errcode = '23514';
  end if;
  return new;
end; $$;
revoke all on function public.new_supplier_invoice_billing_guard() from public, anon, authenticated;
drop trigger if exists new_supplier_invoice_billing_guard on public.new_supplier_invoices;
create trigger new_supplier_invoice_billing_guard before insert on public.new_supplier_invoices
  for each row execute function public.new_supplier_invoice_billing_guard();

-- Invoices bill accepted quantity not yet billed. First invoice = ORIGINAL; later ones = SUPPLEMENTARY.
create or replace function public.new_supplier_generate_invoice(p_purchase_order_id uuid, p_tax_rate numeric, p_due_date date default null::date, p_notes text default ''::text)
 returns public.new_supplier_invoices
 language plpgsql security definer set search_path to ''
as $function$
declare p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); inv public.new_supplier_invoices%rowtype;
        v_tax numeric(14,2); v_sub numeric(14,2); v_due date; v_prev text; v_qty numeric; v_billed numeric; v_orig uuid;
begin
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.supplier_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = '42501'; end if;
  if p.status in ('AWAITING_PAYMENT','CANCELLED') then
    raise exception 'An invoice can only be generated for a confirmed purchase order (status is %).', p.status;
  end if;
  if coalesce(p.received_quantity, 0) <= 0 then
    raise exception 'An invoice can be issued only after the manufacturer has inspected the delivery.' using errcode = '22023';
  end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 then raise exception 'Enter the applicable tax rate (0 if none).'; end if;
  select coalesce(sum(quantity), 0) into v_billed from public.new_supplier_invoices where purchase_order_id = p.id and status <> 'CANCELLED';
  select id into v_orig from public.new_supplier_invoices where purchase_order_id = p.id and invoice_kind = 'ORIGINAL';
  v_qty := coalesce(p.accepted_quantity, 0) - v_billed;
  if v_qty <= 0 then
    raise exception 'All accepted quantity is already invoiced (% % billed).', v_billed, p.unit using errcode = '22023';
  end if;
  v_sub := round(v_qty * p.price_per_unit, 2);
  v_tax := round(v_sub * p_tax_rate / 100, 2);
  v_due := coalesce(p_due_date, current_date + coalesce(p.credit_days, 0));
  v_prev := public.new_mfg_begin_internal();
  insert into public.new_supplier_invoices (purchase_order_id, supplier_user_id, manufacturer_user_id, material_name, quantity,
    unit, price_per_unit, subtotal, tax_rate, tax_amount, total_amount, due_date, notes, invoice_kind, parent_invoice_id)
  values (p.id, v_uid, p.manufacturer_user_id, p.material_name, v_qty, p.unit, p.price_per_unit, v_sub, p_tax_rate, v_tax,
    v_sub + v_tax, v_due, left(coalesce(p_notes, ''), 500),
    case when v_orig is null then 'ORIGINAL' else 'SUPPLEMENTARY' end, v_orig)
  returning * into inv;
  perform public.new_notify(p.manufacturer_user_id, 'manufacturer', 'INVOICE',
    case when v_orig is null then 'Invoice ' else 'Supplementary invoice ' end || inv.invoice_number,
    p.material_name || ' · ' || v_qty || ' ' || p.unit || ' · Rs. ' || inv.total_amount || ' · due ' || inv.due_date, 'receipt-outline',
    '/manufacturer/newPurchaseOrders', null, 'inv:' || inv.id);
  perform public.new_supplier_audit(v_uid, case when v_orig is null then 'INVOICE_GENERATED' else 'SUPPLEMENTARY_INVOICE_GENERATED' end,
    null, inv.invoice_number, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return inv;
end; $function$;

-- 3. Receivables: allocate the purchase order's verified payment across its invoices in issue order.
create or replace view public.new_supplier_receivables with (security_invoker = true) as
 select i.id as invoice_id, i.invoice_number, i.purchase_order_id, i.supplier_user_id, i.manufacturer_user_id,
    i.material_name, i.quantity, i.unit, i.subtotal, i.tax_rate, i.tax_amount, i.total_amount, i.invoice_date, i.due_date,
    i.status, x.verified_paid, x.recorded_receipts,
    (x.verified_paid + x.recorded_receipts) as amount_received,
    greatest(i.total_amount - x.verified_paid - x.recorded_receipts, 0::numeric) as outstanding_amount,
    case
      when i.status = 'CANCELLED' then 'CANCELLED'
      when (x.verified_paid + x.recorded_receipts) >= i.total_amount then 'PAID'
      when i.due_date < current_date then 'OVERDUE'
      when (x.verified_paid + x.recorded_receipts) > 0 then 'PARTIALLY_PAID'
      else 'UNPAID'
    end as payment_state,
    i.invoice_kind, i.parent_invoice_id
 from public.new_supplier_invoices i
 cross join lateral (
   select
     greatest(least(i.total_amount,
       coalesce((select sum(h.amount_inr) from public.new_supplier_payment_history h
                  where h.purchase_order_id = i.purchase_order_id and h.payment_status = 'PAID' and h.failure_reason is null), 0)
       - coalesce((select sum(e.total_amount) from public.new_supplier_invoices e
                  where e.purchase_order_id = i.purchase_order_id and e.status <> 'CANCELLED'
                    and (e.created_at, e.id) < (i.created_at, i.id)), 0)), 0::numeric) as verified_paid,
     coalesce((select sum(r.amount_inr) from public.new_supplier_invoice_receipts r where r.invoice_id = i.id), 0::numeric) as recorded_receipts
 ) x;

-- 4. manufacturer_products ----------------------------------------------------------------------------------------
create table if not exists public.manufacturer_products (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 120),
  category text not null default '' check (length(category) <= 80),
  packaging_sizes jsonb not null default '[]'::jsonb check (jsonb_typeof(packaging_sizes) = 'array'),
  shelf_life text not null default '' check (length(shelf_life) <= 80),
  selling_price numeric(12,2) not null default 0 check (selling_price >= 0),
  is_active boolean not null default true,
  image_url text not null default '' check (length(image_url) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists manufacturer_products_owner_idx on public.manufacturer_products (manufacturer_id, created_at desc);
alter table public.manufacturer_products enable row level security;

create or replace function public.new_manufacturer_products_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then new.manufacturer_id := auth.uid(); new.created_at := now();
  else new.manufacturer_id := old.manufacturer_id; new.created_at := old.created_at; end if;
  new.updated_at := now();
  return new;
end; $$;
revoke all on function public.new_manufacturer_products_guard() from public, anon, authenticated;
drop trigger if exists new_manufacturer_products_guard on public.manufacturer_products;
create trigger new_manufacturer_products_guard before insert or update on public.manufacturer_products
  for each row execute function public.new_manufacturer_products_guard();

drop policy if exists new_mp_owner_read on public.manufacturer_products;
create policy new_mp_owner_read on public.manufacturer_products for select to authenticated
  using (manufacturer_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists new_mp_owner_insert on public.manufacturer_products;
create policy new_mp_owner_insert on public.manufacturer_products for insert to authenticated
  with check (manufacturer_id = (select auth.uid()) and (select public.is_approved_manufacturer()));
drop policy if exists new_mp_owner_update on public.manufacturer_products;
create policy new_mp_owner_update on public.manufacturer_products for update to authenticated
  using (manufacturer_id = (select auth.uid())) with check (manufacturer_id = (select auth.uid()));
drop policy if exists new_mp_owner_delete on public.manufacturer_products;
create policy new_mp_owner_delete on public.manufacturer_products for delete to authenticated
  using (manufacturer_id = (select auth.uid()));
revoke all on public.manufacturer_products from anon;
grant select, insert, update, delete on public.manufacturer_products to authenticated;

-- 5. Realtime for invoices (both parties see new original/supplementary invoices live; RLS still applies).
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='new_supplier_invoices') then
    alter publication supabase_realtime add table public.new_supplier_invoices;
  end if;
end $$;
