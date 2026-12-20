-- PicklePro · Manufacturer module · migration 02: material receiving, raw lots, append-only ledger.
-- Depends on new_mfg_01 (purchase orders, helpers). Clients have SELECT only; every write goes through
-- SECURITY DEFINER RPCs that check auth.uid(), ownership and approval inside one transaction.

create sequence if not exists public.new_raw_lot_seq start 1001;
create sequence if not exists public.new_material_receipt_seq start 1001;

-- ---------------------------------------------------------------------
-- 1. Receipts (one row per delivery event; partial deliveries are separate receipts)
-- ---------------------------------------------------------------------
create table if not exists public.new_material_receipts (
  id uuid primary key default gen_random_uuid(),
  receipt_no text not null unique default ('GRN-' || nextval('public.new_material_receipt_seq')::text),
  purchase_order_id uuid not null references public.new_purchase_orders(id) on delete restrict,
  manufacturer_user_id uuid not null references auth.users(id),
  supplier_user_id uuid not null references auth.users(id),
  material_name text not null,
  ordered_quantity numeric(14,3) not null,
  delivered_quantity numeric(14,3) not null check (delivered_quantity > 0),
  accepted_quantity numeric(14,3) not null check (accepted_quantity >= 0),
  rejected_quantity numeric(14,3) not null check (rejected_quantity >= 0),
  unit text not null default 'kg',
  rejection_reason text,
  quality_grade text not null default '',
  supplier_batch_ref text,
  expiry_date date,
  storage_location text not null default '',
  delivery_note text not null default '',
  photo_paths text[] not null default '{}',
  has_discrepancy boolean not null default false,
  received_by uuid not null,
  received_at timestamptz not null default now(),
  constraint new_receipt_qty_balance check (accepted_quantity + rejected_quantity = delivered_quantity),
  constraint new_receipt_reject_reason check (rejected_quantity = 0 or length(coalesce(rejection_reason, '')) > 2)
);
create index if not exists new_receipts_mfg_idx on public.new_material_receipts (manufacturer_user_id, received_at desc);
create index if not exists new_receipts_po_idx on public.new_material_receipts (purchase_order_id);

-- ---------------------------------------------------------------------
-- 2. Lots (traceable to receipt, PO and supplier)
-- ---------------------------------------------------------------------
create table if not exists public.new_raw_material_lots (
  id uuid primary key default gen_random_uuid(),
  lot_code text not null unique default ('LOT-' || nextval('public.new_raw_lot_seq')::text),
  manufacturer_user_id uuid not null references auth.users(id),
  receipt_id uuid references public.new_material_receipts(id) on delete restrict,
  purchase_order_id uuid references public.new_purchase_orders(id) on delete restrict,
  supplier_user_id uuid references auth.users(id),
  supplier_name text not null default '',
  material_name text not null,
  material_key text not null,
  unit text not null default 'kg',
  quality_grade text not null default '',
  unit_cost numeric(12,2),
  received_quantity numeric(14,3) not null check (received_quantity >= 0),
  on_hand_quantity numeric(14,3) not null default 0 check (on_hand_quantity >= 0),
  reserved_quantity numeric(14,3) not null default 0 check (reserved_quantity >= 0),
  expiry_date date,
  storage_location text not null default '',
  received_at timestamptz not null default now(),
  status text not null default 'ACTIVE' check (status in ('ACTIVE','DEPLETED','QUARANTINE','EXPIRED')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint new_lot_reserved_le_onhand check (reserved_quantity <= on_hand_quantity)
);
create index if not exists new_lots_mfg_mat_idx on public.new_raw_material_lots (manufacturer_user_id, material_key, received_at);

-- ---------------------------------------------------------------------
-- 3. Ledger (append-only)
-- ---------------------------------------------------------------------
create table if not exists public.new_raw_material_ledger (
  id bigserial primary key,
  manufacturer_user_id uuid not null,
  lot_id uuid not null references public.new_raw_material_lots(id) on delete restrict,
  material_key text not null,
  entry_type text not null check (entry_type in ('RECEIVED','RESERVED','RELEASED','CONSUMED','ADJUSTED','WASTED','RETURNED')),
  quantity numeric(14,3) not null check (quantity <> 0),
  from_reserved boolean not null default false,
  on_hand_after numeric(14,3) not null,
  reserved_after numeric(14,3) not null,
  ref_type text,
  ref_id text,
  note text not null default '',
  actor_user_id uuid,
  created_at timestamptz not null default now()
);
-- the same business event can never post twice to the same lot (no duplicate consumption)
create unique index if not exists new_ledger_no_dupes on public.new_raw_material_ledger (lot_id, entry_type, ref_type, ref_id)
  where ref_id is not null;
create index if not exists new_ledger_mfg_idx on public.new_raw_material_ledger (manufacturer_user_id, created_at desc);

create or replace function public.new_ledger_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The raw material ledger is append-only.' using errcode = '42501';
end; $$;
drop trigger if exists new_ledger_no_update on public.new_raw_material_ledger;
create trigger new_ledger_no_update before update or delete on public.new_raw_material_ledger
  for each row execute function public.new_ledger_immutable();

-- Low-stock thresholds (manufacturer-owned)
create table if not exists public.new_raw_material_thresholds (
  manufacturer_user_id uuid not null references auth.users(id),
  material_key text not null,
  material_name text not null,
  min_quantity numeric(14,3) not null check (min_quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (manufacturer_user_id, material_key)
);

-- ---------------------------------------------------------------------
-- 4. RLS: read own rows; the supplier may read receipts for their POs. No client writes.
-- ---------------------------------------------------------------------
alter table public.new_material_receipts enable row level security;
alter table public.new_raw_material_lots enable row level security;
alter table public.new_raw_material_ledger enable row level security;
alter table public.new_raw_material_thresholds enable row level security;

drop policy if exists receipts_read on public.new_material_receipts;
create policy receipts_read on public.new_material_receipts for select to authenticated
  using ((select auth.uid()) in (manufacturer_user_id, supplier_user_id) or (select public.is_admin()));
drop policy if exists lots_read on public.new_raw_material_lots;
create policy lots_read on public.new_raw_material_lots for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists ledger_read on public.new_raw_material_ledger;
create policy ledger_read on public.new_raw_material_ledger for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));
drop policy if exists thresholds_read on public.new_raw_material_thresholds;
create policy thresholds_read on public.new_raw_material_thresholds for select to authenticated
  using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()));

grant select on public.new_material_receipts, public.new_raw_material_lots, public.new_raw_material_ledger,
  public.new_raw_material_thresholds to authenticated;
grant all on public.new_material_receipts, public.new_raw_material_lots, public.new_raw_material_ledger,
  public.new_raw_material_thresholds to service_role;
grant usage, select on sequence public.new_raw_material_ledger_id_seq to service_role;

-- ---------------------------------------------------------------------
-- 5. The only function that moves raw stock (internal; not callable by clients)
-- ---------------------------------------------------------------------
create or replace function public.new_raw_ledger_post(
  p_lot_id uuid, p_type text, p_quantity numeric, p_ref_type text, p_ref_id text,
  p_note text, p_actor uuid, p_from_reserved boolean default false)
returns public.new_raw_material_ledger
language plpgsql security definer set search_path = '' as $$
declare l public.new_raw_material_lots%rowtype; v_on numeric; v_res numeric; r public.new_raw_material_ledger%rowtype;
begin
  if p_quantity is null or p_quantity = 0 then raise exception 'Quantity must be non-zero.' using errcode = '22023'; end if;
  if p_type <> 'ADJUSTED' and p_quantity < 0 then raise exception 'Quantity must be positive.' using errcode = '22023'; end if;
  select * into l from public.new_raw_material_lots where id = p_lot_id for update;
  if not found then raise exception 'Lot not found.' using errcode = 'P0002'; end if;
  if p_ref_id is not null and exists (select 1 from public.new_raw_material_ledger
       where lot_id = p_lot_id and entry_type = p_type and ref_type is not distinct from p_ref_type and ref_id = p_ref_id) then
    raise exception 'This stock movement was already posted (%/%).', p_type, p_ref_id using errcode = '23505';
  end if;
  v_on := l.on_hand_quantity; v_res := l.reserved_quantity;
  case p_type
    when 'RECEIVED' then v_on := v_on + p_quantity;
    when 'RESERVED' then
      if v_on - v_res < p_quantity then raise exception 'Insufficient available stock in lot %.', l.lot_code using errcode = '23514'; end if;
      v_res := v_res + p_quantity;
    when 'RELEASED' then
      if v_res < p_quantity then raise exception 'Cannot release more than reserved in lot %.', l.lot_code using errcode = '23514'; end if;
      v_res := v_res - p_quantity;
    when 'CONSUMED', 'WASTED', 'RETURNED' then
      if p_from_reserved then
        if v_res < p_quantity then raise exception 'Cannot consume more than reserved in lot %.', l.lot_code using errcode = '23514'; end if;
        v_res := v_res - p_quantity;
      elsif v_on - v_res < p_quantity then
        raise exception 'Insufficient available stock in lot %.', l.lot_code using errcode = '23514';
      end if;
      v_on := v_on - p_quantity;
    when 'ADJUSTED' then
      if v_on + p_quantity < v_res then raise exception 'Adjustment would drop stock below reserved quantity.' using errcode = '23514'; end if;
      if v_on + p_quantity < 0 then raise exception 'Stock cannot go negative in lot %.', l.lot_code using errcode = '23514'; end if;
      v_on := v_on + p_quantity;
    else raise exception 'Unknown ledger entry type %.', p_type using errcode = '22023';
  end case;
  update public.new_raw_material_lots
     set on_hand_quantity = v_on, reserved_quantity = v_res, updated_at = now(),
         status = case when v_on = 0 and status = 'ACTIVE' then 'DEPLETED' when v_on > 0 and status = 'DEPLETED' then 'ACTIVE' else status end
   where id = l.id;
  insert into public.new_raw_material_ledger (manufacturer_user_id, lot_id, material_key, entry_type, quantity, from_reserved,
    on_hand_after, reserved_after, ref_type, ref_id, note, actor_user_id)
  values (l.manufacturer_user_id, l.id, l.material_key, p_type, p_quantity, coalesce(p_from_reserved, false), v_on, v_res,
    p_ref_type, p_ref_id, left(coalesce(p_note, ''), 500), p_actor)
  returning * into r;
  return r;
end; $$;
revoke all on function public.new_raw_ledger_post(uuid, text, numeric, text, text, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.new_raw_ledger_post(uuid, text, numeric, text, text, text, uuid, boolean) to service_role;

-- ---------------------------------------------------------------------
-- 6. Receive material against a purchase order (partial deliveries; only ACCEPTED qty enters stock)
-- ---------------------------------------------------------------------
create or replace function public.new_receive_material(
  p_purchase_order_id uuid, p_accepted_quantity numeric, p_rejected_quantity numeric,
  p_rejection_reason text default null, p_quality_grade text default '', p_supplier_batch_ref text default null,
  p_expiry_date date default null, p_storage_location text default '', p_delivery_note text default '',
  p_photo_paths text[] default '{}')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_info record; p public.new_purchase_orders%rowtype; v_acc numeric := coalesce(p_accepted_quantity, 0);
  v_rej numeric := coalesce(p_rejected_quantity, 0); v_rc public.new_material_receipts%rowtype; v_lot public.new_raw_material_lots%rowtype;
  v_new_status text; v_path text;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can receive material.' using errcode = '42501'; end if;
  select * into p from public.new_purchase_orders where id = p_purchase_order_id for update;
  if not found or p.manufacturer_user_id <> v_uid then raise exception 'Purchase order not found.' using errcode = 'P0002'; end if;
  if p.status not in ('DISPATCHED','PARTIALLY_RECEIVED') then
    raise exception 'Purchase order is % — material can be received only after the supplier dispatches it.', p.status using errcode = 'P0001';
  end if;
  if v_acc < 0 or v_rej < 0 or v_acc + v_rej <= 0 then raise exception 'Enter the delivered quantity (accepted + rejected).' using errcode = '22023'; end if;
  if p.accepted_quantity + v_acc > p.quantity then
    raise exception 'Accepted quantity would exceed the ordered quantity (% of % % already accepted).', p.accepted_quantity, p.quantity, p.unit using errcode = '23514';
  end if;
  if v_rej > 0 and length(coalesce(p_rejection_reason, '')) < 3 then raise exception 'A rejection reason is required.' using errcode = '22023'; end if;
  foreach v_path in array coalesce(p_photo_paths, '{}') loop
    if split_part(v_path, '/', 1) <> v_uid::text then raise exception 'Photo path must be inside your own folder.' using errcode = '42501'; end if;
  end loop;

  insert into public.new_material_receipts (purchase_order_id, manufacturer_user_id, supplier_user_id, material_name, ordered_quantity,
    delivered_quantity, accepted_quantity, rejected_quantity, unit, rejection_reason, quality_grade, supplier_batch_ref, expiry_date,
    storage_location, delivery_note, photo_paths, has_discrepancy, received_by)
  values (p.id, v_uid, p.supplier_user_id, p.material_name, p.quantity, v_acc + v_rej, v_acc, v_rej, p.unit,
    nullif(p_rejection_reason, ''), coalesce(nullif(p_quality_grade, ''), p.quality_grade), nullif(p_supplier_batch_ref, ''), p_expiry_date,
    left(coalesce(p_storage_location, ''), 120), left(coalesce(p_delivery_note, ''), 500), coalesce(p_photo_paths, '{}'),
    v_rej > 0 or (p.received_quantity + v_acc + v_rej) > p.quantity, v_uid)
  returning * into v_rc;

  if v_acc > 0 then
    insert into public.new_raw_material_lots (manufacturer_user_id, receipt_id, purchase_order_id, supplier_user_id, supplier_name,
      material_name, material_key, unit, quality_grade, unit_cost, received_quantity, expiry_date, storage_location)
    values (v_uid, v_rc.id, p.id, p.supplier_user_id, p.supplier_name, p.material_name, lower(btrim(p.material_name)), p.unit,
      v_rc.quality_grade, p.price_per_unit, v_acc, p_expiry_date, v_rc.storage_location)
    returning * into v_lot;
    perform public.new_raw_ledger_post(v_lot.id, 'RECEIVED', v_acc, 'receipt', v_rc.id::text, 'Accepted on ' || v_rc.receipt_no, v_uid);
  end if;

  v_new_status := case when p.accepted_quantity + v_acc >= p.quantity then 'RECEIVED' else 'PARTIALLY_RECEIVED' end;
  perform set_config('app.new_po_note', v_rc.receipt_no || ': accepted ' || v_acc || ', rejected ' || v_rej, true);
  update public.new_purchase_orders
     set received_quantity = received_quantity + v_acc + v_rej, accepted_quantity = accepted_quantity + v_acc,
         rejected_quantity = rejected_quantity + v_rej, status = v_new_status
   where id = p.id;

  if v_rc.has_discrepancy then
    perform public.new_notify(p.supplier_user_id, 'supplier', 'PURCHASE_ORDER',
      'Delivery discrepancy on ' || p.po_number,
      v_rc.receipt_no || ': ' || v_rej || ' ' || p.unit || ' rejected' || coalesce(' — ' || v_rc.rejection_reason, ''),
      'alert-circle-outline', '/supplier/order/' || p.id, null, 'receipt:' || v_rc.id);
  end if;
  return jsonb_build_object('receiptId', v_rc.id, 'receiptNo', v_rc.receipt_no, 'lotId', v_lot.id, 'lotCode', v_lot.lot_code,
    'poStatus', v_new_status, 'acceptedQuantity', v_acc, 'rejectedQuantity', v_rej, 'hasDiscrepancy', v_rc.has_discrepancy);
end; $$;

-- ---------------------------------------------------------------------
-- 7. Manufacturer stock actions: adjust / waste / return (always with a reason)
-- ---------------------------------------------------------------------
create or replace function public.new_raw_stock_action(p_lot_id uuid, p_action text, p_quantity numeric, p_reason text)
returns public.new_raw_material_ledger
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); l public.new_raw_material_lots%rowtype; v_type text; v_qty numeric; r public.new_raw_material_ledger%rowtype;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into l from public.new_raw_material_lots where id = p_lot_id;
  if not found or l.manufacturer_user_id <> v_uid then raise exception 'Lot not found.' using errcode = 'P0002'; end if;
  if length(coalesce(p_reason, '')) < 3 then raise exception 'A reason is required for every stock correction.' using errcode = '22023'; end if;
  v_type := case upper(p_action) when 'ADJUST' then 'ADJUSTED' when 'WASTE' then 'WASTED' when 'RETURN' then 'RETURNED' else null end;
  if v_type is null then raise exception 'Unknown stock action.' using errcode = '22023'; end if;
  v_qty := p_quantity;
  r := public.new_raw_ledger_post(p_lot_id, v_type, v_qty, 'manual', gen_random_uuid()::text, p_reason, v_uid);
  return r;
end; $$;

create or replace function public.new_raw_set_threshold(p_material_name text, p_min_quantity numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can set thresholds.' using errcode = '42501'; end if;
  insert into public.new_raw_material_thresholds (manufacturer_user_id, material_key, material_name, min_quantity)
  values (v_uid, lower(btrim(p_material_name)), btrim(p_material_name), p_min_quantity)
  on conflict (manufacturer_user_id, material_key) do update set min_quantity = excluded.min_quantity, material_name = excluded.material_name, updated_at = now();
end; $$;

revoke all on function public.new_receive_material(uuid, numeric, numeric, text, text, text, date, text, text, text[]) from public, anon;
revoke all on function public.new_raw_stock_action(uuid, text, numeric, text) from public, anon;
revoke all on function public.new_raw_set_threshold(text, numeric) from public, anon;
grant execute on function public.new_receive_material(uuid, numeric, numeric, text, text, text, date, text, text, text[]) to authenticated;
grant execute on function public.new_raw_stock_action(uuid, text, numeric, text) to authenticated;
grant execute on function public.new_raw_set_threshold(text, numeric) to authenticated;

-- ---------------------------------------------------------------------
-- 8. Aggregated raw stock view (per material) with low-stock and expiry flags
-- ---------------------------------------------------------------------
create or replace view public.new_raw_material_stock with (security_invoker = true) as
select l.manufacturer_user_id, l.material_key, min(l.material_name) as material_name, min(l.unit) as unit,
       sum(l.on_hand_quantity) as on_hand_quantity, sum(l.reserved_quantity) as reserved_quantity,
       sum(l.on_hand_quantity - l.reserved_quantity) as available_quantity,
       count(*) filter (where l.on_hand_quantity > 0) as active_lots,
       min(l.expiry_date) filter (where l.on_hand_quantity > 0) as nearest_expiry,
       case when sum(l.on_hand_quantity) > 0 then round(sum(l.on_hand_quantity * coalesce(l.unit_cost, 0)) / sum(l.on_hand_quantity), 2) end as avg_unit_cost,
       t.min_quantity,
       (t.min_quantity is not null and sum(l.on_hand_quantity - l.reserved_quantity) < t.min_quantity) as is_low_stock
from public.new_raw_material_lots l
left join public.new_raw_material_thresholds t on t.manufacturer_user_id = l.manufacturer_user_id and t.material_key = l.material_key
group by l.manufacturer_user_id, l.material_key, t.min_quantity;
grant select on public.new_raw_material_stock to authenticated;

-- ---------------------------------------------------------------------
-- 9. Private bucket for receiving photos (folder = manufacturer uid)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('material-receipt-photos', 'material-receipt-photos', false, 10485760, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
drop policy if exists receipt_photos_insert on storage.objects;
create policy receipt_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'material-receipt-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists receipt_photos_read on storage.objects;
create policy receipt_photos_read on storage.objects for select to authenticated
  using (bucket_id = 'material-receipt-photos' and ((storage.foldername(name))[1] = (select auth.uid())::text or (select public.is_admin())));
