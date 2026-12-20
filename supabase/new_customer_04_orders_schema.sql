-- PicklePro Customer Module — Migration 04: orders, per-manufacturer fulfilments, status history,
-- invoices, payments, refunds, webhook events. Additive only.
--
-- Lifecycle (stored value -> user-facing name):
--   NEW_ORDER (= ORDER_PLACED), CONFIRMED, REJECTED, PREPARING, READY_FOR_DISPATCH, PICKED_UP,
--   DISPATCHED, IN_TRANSIT, OUT_FOR_DELIVERY, DELIVERED, DELIVERY_FAILED, CANCELLED,
--   RETURN_REQUESTED, RETURNED.
-- NEW_ORDER is kept as the stored value because the existing app's canonical status enum uses it.
--
-- Writes to every table in this file happen ONLY through SECURITY DEFINER RPCs / Edge Functions.
-- Clients get SELECT (row-scoped by RLS) and nothing else.

create sequence if not exists public.new_customer_order_seq start 300001;

create table if not exists public.customer_orders (
  id text primary key,
  user_id uuid not null references auth.users(id),
  customer_profile_id uuid,
  order_number text not null unique,
  invoice_number text not null unique,
  checkout_group_id text,
  idempotency_key text not null,
  status text not null default 'NEW_ORDER' check (status in ('NEW_ORDER','CONFIRMED','PREPARING','READY_FOR_DISPATCH',
    'PICKED_UP','DISPATCHED','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','DELIVERY_FAILED','CANCELLED','REJECTED',
    'RETURN_REQUESTED','RETURNED')),
  payment_method text not null check (payment_method in ('Cash on Delivery','Razorpay')),
  payment_status text not null check (payment_status in ('UNPAID','PENDING','AUTHORIZED','PAID','FAILED','CANCELLED',
    'REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED')),
  awaiting_payment boolean not null default false,
  payment_expires_at timestamptz,
  razorpay_order_id text unique,
  razorpay_payment_id text unique,
  transaction_ref text,
  address text not null,
  address_snapshot jsonb not null,
  delivery_slot_date date not null,
  delivery_slot_window text not null check (delivery_slot_window in ('morning','evening')),
  date_label text not null,
  expected_date text not null,
  items jsonb not null,
  subtotal integer not null check (subtotal >= 0),
  delivery_charge integer not null default 0 check (delivery_charge >= 0),
  discount integer not null default 0 check (discount >= 0),
  tax integer not null default 0 check (tax >= 0),
  total integer not null check (total >= 0),
  promo_code text,
  tax_rate numeric(6,4) not null default 0,
  customer_name text not null default '',
  customer_phone text not null default '',
  customer_email text not null default '',
  manufacturer_id uuid,
  manufacturer_profile_id uuid,
  manufacturer_name text,
  routing_status text not null default 'ROUTED' check (routing_status in ('ROUTED','PENDING_ADMIN_RESOLUTION','REASSIGNED')),
  fulfillment_count integer not null default 1,
  courier_partner text,
  tracking_id text,
  dispatch_notes text,
  delivery_confirmation_source text,
  delivery_proof_note text,
  cancel_reason text,
  cancelled_by text,
  confirmed_at timestamptz, preparing_at timestamptz, ready_for_dispatch_at timestamptz, picked_up_at timestamptz,
  dispatched_at timestamptz, out_for_delivery_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
  rejected_at timestamptz, returned_at timestamptz,
  timeline jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key),
  check (total = greatest(subtotal - discount, 0) + tax + delivery_charge)
);
create index if not exists customer_orders_user_idx on public.customer_orders(user_id, created_at desc);
create index if not exists customer_orders_awaiting_idx on public.customer_orders(payment_expires_at) where awaiting_payment;

create table if not exists public.new_manufacturer_order_fulfillments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id) on delete restrict,
  order_number text not null,
  manufacturer_id uuid references public.manufacturer_profiles(id),
  manufacturer_profile_id uuid,
  manufacturer_name text not null default '',
  routing_status text not null default 'ROUTED' check (routing_status in ('ROUTED','PENDING_ADMIN_RESOLUTION','REASSIGNED')),
  fulfillment_status text not null default 'NEW_ORDER' check (fulfillment_status in ('NEW_ORDER','CONFIRMED','PREPARING',
    'READY_FOR_DISPATCH','PICKED_UP','DISPATCHED','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','DELIVERY_FAILED',
    'CANCELLED','REJECTED','RETURN_REQUESTED','RETURNED')),
  visible_to_manufacturer boolean not null default false,
  item_count integer not null default 0,
  total_weight_grams integer not null default 0,
  subtotal integer not null default 0,
  discount integer not null default 0,
  tax integer not null default 0,
  delivery_charge integer not null default 0,
  total integer not null default 0,
  customer_name text not null default '',
  customer_phone text not null default '',
  delivery_address text not null default '',
  delivery_slot_date date,
  delivery_slot_window text,
  expected_delivery_date text,
  courier_partner text,
  tracking_id text,
  dispatch_notes text,
  delivery_confirmation_source text check (delivery_confirmation_source is null or delivery_confirmation_source in ('MANUFACTURER_DIRECT','COURIER_CONFIRMED')),
  delivery_proof_note text,
  rejection_reason text,
  confirmed_at timestamptz, preparing_at timestamptz, ready_for_dispatch_at timestamptz, picked_up_at timestamptz,
  dispatched_at timestamptz, out_for_delivery_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz,
  rejected_at timestamptz, returned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, manufacturer_id),
  check (fulfillment_status <> 'REJECTED' or length(btrim(coalesce(rejection_reason,''))) >= 3),
  check (fulfillment_status <> 'DELIVERED' or delivery_confirmation_source is not null)
);
create index if not exists new_fulfil_mfg_idx on public.new_manufacturer_order_fulfillments(manufacturer_id, created_at desc);
create index if not exists new_fulfil_order_idx on public.new_manufacturer_order_fulfillments(order_id);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id) on delete restrict,
  fulfillment_id uuid not null references public.new_manufacturer_order_fulfillments(id),
  product_id text not null references public.customer_products(id),
  combo_id text,
  size_label text not null,
  product_name text not null,
  maker text not null default '',
  unit_price integer not null check (unit_price >= 0),
  quantity integer not null check (quantity > 0),
  item_subtotal integer not null check (item_subtotal >= 0),
  weight_grams integer not null default 0,
  image text not null default '',
  manufacturer_id uuid,
  manufacturer_profile_id uuid,
  routing_status text not null default 'ROUTED',
  batch_id text,
  batch_number text,
  preservation_record_id text,
  item_status text not null default 'NEW_ORDER',
  created_at timestamptz not null default now()
);
create index if not exists order_items_order_idx on public.order_items(order_id);
create index if not exists order_items_mfg_idx on public.order_items(manufacturer_id);

create table if not exists public.new_order_status_history (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id),
  fulfillment_id uuid references public.new_manufacturer_order_fulfillments(id),
  from_status text,
  to_status text not null,
  actor_role text not null check (actor_role in ('customer','manufacturer','admin','system','payment_gateway')),
  actor_user_id uuid,
  notes text,
  metadata jsonb,
  created_at timestamptz not null default now()
);
create index if not exists new_hist_order_idx on public.new_order_status_history(order_id, created_at);

create table if not exists public.new_order_invoices (
  order_id text primary key references public.customer_orders(id),
  invoice_number text not null unique,
  invoice_snapshot jsonb not null,
  updated_at timestamptz not null default now()
);

-- Batch allocations: manufacturers record which production batch fulfilled their items.
create table if not exists public.new_batch_allocations (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id),
  order_number text not null,
  fulfillment_id uuid references public.new_manufacturer_order_fulfillments(id),
  manufacturer_id uuid not null,
  preservation_record_id text,
  batch_code text not null,
  production_batch_id text,
  product_id text not null,
  product_name text not null default '',
  preservation_start_date text,
  allocated_quantity_kg numeric(10,3) not null default 0,
  unit text not null default 'kg',
  allocation_status text not null default 'ALLOCATED',
  dispatch_reference text,
  allocated_at timestamptz not null default now(),
  dispatched_at timestamptz,
  restored_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists new_alloc_order_idx on public.new_batch_allocations(order_id);

-- Payments (one row per provider order / COD record)
create table if not exists public.new_payments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id),
  user_id uuid not null,
  provider text not null check (provider in ('RAZORPAY','COD')),
  razorpay_order_id text unique,
  razorpay_payment_id text unique,
  amount_paise integer not null check (amount_paise > 0),
  currency text not null default 'INR',
  status text not null check (status in ('CREATED','PENDING_COLLECTION','AUTHORIZED','CAPTURED','FAILED','CANCELLED',
    'COLLECTED','REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED')),
  method text,
  error_code text,
  error_description text,
  signature_verified boolean not null default false,
  captured_at timestamptz,
  refunded_paise integer not null default 0 check (refunded_paise >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (refunded_paise <= amount_paise)
);
create index if not exists new_payments_order_idx on public.new_payments(order_id);
create index if not exists new_payments_user_idx on public.new_payments(user_id, created_at desc);

-- Payment event history (append-only; every state change seen from verify/webhook/status checks)
create table if not exists public.new_payment_events (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid references public.new_payments(id),
  order_id text,
  source text not null check (source in ('create','verify','webhook','status_check','refund','expiry','cod')),
  event text not null,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index if not exists new_payment_events_order_idx on public.new_payment_events(order_id, created_at);

-- Razorpay webhook idempotency store
create table if not exists public.new_razorpay_webhook_events (
  event_id text primary key,
  event_type text not null,
  signature_valid boolean not null,
  payload jsonb not null,
  processed_at timestamptz,
  processing_error text,
  received_at timestamptz not null default now()
);

-- Refunds. Never marked PROCESSED without a provider refund id.
create table if not exists public.new_refunds (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.customer_orders(id),
  payment_id uuid not null references public.new_payments(id),
  user_id uuid not null,
  fulfillment_id uuid references public.new_manufacturer_order_fulfillments(id),
  return_id text,
  amount_paise integer not null check (amount_paise > 0),
  reason text not null,
  status text not null default 'PENDING' check (status in ('PENDING','PROCESSING','PROCESSED','FAILED')),
  idempotency_key text not null unique,
  razorpay_refund_id text unique,
  failure_reason text,
  requested_by uuid,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  updated_at timestamptz not null default now(),
  check (status <> 'PROCESSED' or razorpay_refund_id is not null)
);
create index if not exists new_refunds_order_idx on public.new_refunds(order_id);

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.customer_orders enable row level security;
alter table public.new_manufacturer_order_fulfillments enable row level security;
alter table public.order_items enable row level security;
alter table public.new_order_status_history enable row level security;
alter table public.new_order_invoices enable row level security;
alter table public.new_batch_allocations enable row level security;
alter table public.new_payments enable row level security;
alter table public.new_payment_events enable row level security;
alter table public.new_razorpay_webhook_events enable row level security;
alter table public.new_refunds enable row level security;

revoke all on public.customer_orders, public.new_manufacturer_order_fulfillments, public.order_items,
  public.new_order_status_history, public.new_order_invoices, public.new_batch_allocations, public.new_payments,
  public.new_payment_events, public.new_razorpay_webhook_events, public.new_refunds from anon, authenticated;
grant select on public.customer_orders, public.new_manufacturer_order_fulfillments, public.order_items,
  public.new_order_status_history, public.new_order_invoices, public.new_batch_allocations, public.new_payments,
  public.new_refunds to authenticated;

-- helper: is the caller the manufacturer of a visible fulfilment?
create or replace function public.new_is_my_fulfillment(p_fulfillment_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from new_manufacturer_order_fulfillments f
                  where f.id = p_fulfillment_id and f.manufacturer_id = auth.uid() and f.visible_to_manufacturer);
$$;
revoke all on function public.new_is_my_fulfillment(uuid) from public, anon;
grant execute on function public.new_is_my_fulfillment(uuid) to authenticated;

-- Customers: their own orders. Manufacturers never read customer_orders directly (it holds all items).
drop policy if exists orders_customer_read on public.customer_orders;
create policy orders_customer_read on public.customer_orders for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists fulfil_read on public.new_manufacturer_order_fulfillments;
create policy fulfil_read on public.new_manufacturer_order_fulfillments for select to authenticated
  using ((manufacturer_id = auth.uid() and visible_to_manufacturer)
         or exists (select 1 from customer_orders o where o.id = order_id and o.user_id = auth.uid())
         or public.is_admin());

drop policy if exists order_items_read on public.order_items;
create policy order_items_read on public.order_items for select to authenticated
  using (public.new_is_my_fulfillment(fulfillment_id)
         or exists (select 1 from customer_orders o where o.id = order_id and o.user_id = auth.uid())
         or public.is_admin());

drop policy if exists history_read on public.new_order_status_history;
create policy history_read on public.new_order_status_history for select to authenticated
  using (exists (select 1 from customer_orders o where o.id = order_id and o.user_id = auth.uid())
         or (fulfillment_id is not null and public.new_is_my_fulfillment(fulfillment_id))
         or public.is_admin());

drop policy if exists invoices_read on public.new_order_invoices;
create policy invoices_read on public.new_order_invoices for select to authenticated
  using (exists (select 1 from customer_orders o where o.id = order_id and o.user_id = auth.uid()) or public.is_admin());

drop policy if exists alloc_read on public.new_batch_allocations;
create policy alloc_read on public.new_batch_allocations for select to authenticated
  using (manufacturer_id = auth.uid()
         or exists (select 1 from customer_orders o where o.id = order_id and o.user_id = auth.uid())
         or public.is_admin());

drop policy if exists payments_read on public.new_payments;
create policy payments_read on public.new_payments for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists refunds_read on public.new_refunds;
create policy refunds_read on public.new_refunds for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Wishlist upsert (PostgREST merge-duplicates) needs UPDATE privilege
grant update on public.customer_wishlist to authenticated;

-- Realtime (RLS applies to postgres_changes)
do $$
declare t text;
begin
  foreach t in array array['customer_orders','new_manufacturer_order_fulfillments','order_items',
                           'new_order_status_history','new_refunds','new_payments'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; end;
  end loop;
end $$;
