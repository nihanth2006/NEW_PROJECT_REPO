-- PicklePro Customer Module — Migration 05: transactional order RPCs.
-- Every function runs in a single transaction: either everything is written or nothing is.
--   new_place_order                (customer)       order + items + fulfilments + stock reservation + slot booking
--   new_customer_cancel_order      (customer)       policy-checked cancellation, stock/slot release, refund request
--   new_update_fulfillment_status  (manufacturer/admin) validated transition + history + rollup + notifications
--   new_assign_order_batches       (manufacturer)   batch numbers for own items
--   new_mark_order_paid / new_mark_payment_state / new_expire_unpaid_orders /
--   new_claim_refund / new_record_refund_result   (service_role only; called by Edge Functions)

alter table public.order_items add column if not exists stock_state text not null default 'RESERVED'
  check (stock_state in ('RESERVED','RELEASED','FINALIZED'));
alter table public.customer_orders add column if not exists slot_released boolean not null default false;

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
create or replace function public.new_ist_today() returns date language sql stable as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

create or replace function public.new_slot_label(p_window text) returns text language sql immutable as $$
  select case p_window when 'morning' then 'Morning · 9 AM – 1 PM' else 'Evening · 4 PM – 8 PM' end;
$$;

-- Release reserved stock for an order (optionally a single fulfilment). Idempotent per item.
create or replace function public.new_release_order_stock(p_order_id text, p_fulfillment_id uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select * from order_items
            where order_id = p_order_id and stock_state = 'RESERVED'
              and (p_fulfillment_id is null or fulfillment_id = p_fulfillment_id)
            order by product_id, size_label
            for update
  loop
    update new_product_inventory
       set reserved_jars = greatest(reserved_jars - r.quantity, 0),
           available_jars = available_jars + r.quantity, updated_at = now()
     where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_id;
    insert into new_inventory_movements(product_id, size_label, manufacturer_id, movement, quantity, order_id, actor_user_id)
    values (r.product_id, r.size_label, r.manufacturer_id, 'RELEASE', r.quantity, p_order_id, auth.uid());
    update order_items set stock_state = 'RELEASED' where id = r.id;
  end loop;
end;
$$;

-- Convert reserved stock into sold stock (on dispatch / pickup / delivery). Idempotent per item.
create or replace function public.new_finalize_order_stock(p_order_id text, p_fulfillment_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select * from order_items
            where order_id = p_order_id and fulfillment_id = p_fulfillment_id and stock_state = 'RESERVED'
            order by product_id, size_label for update
  loop
    update new_product_inventory
       set reserved_jars = greatest(reserved_jars - r.quantity, 0), updated_at = now()
     where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_id;
    insert into new_inventory_movements(product_id, size_label, manufacturer_id, movement, quantity, order_id, actor_user_id)
    values (r.product_id, r.size_label, r.manufacturer_id, 'FINALIZE', r.quantity, p_order_id, auth.uid());
    update order_items set stock_state = 'FINALIZED' where id = r.id;
  end loop;
end;
$$;

create or replace function public.new_release_order_slot(p_order_id text)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  select * into o from customer_orders where id = p_order_id for update;
  if not found or o.slot_released then return; end if;
  update new_delivery_slots set booked = greatest(booked - 1, 0), updated_at = now()
   where slot_date = o.delivery_slot_date and slot_window = o.delivery_slot_window;
  update customer_orders set slot_released = true where id = p_order_id;
end;
$$;

-- Request a refund (PENDING). Duplicate-safe via idempotency key and the paid-amount ceiling.
create or replace function public.new_request_refund(p_order_id text, p_amount_paise integer, p_reason text,
  p_idempotency_key text, p_fulfillment_id uuid default null, p_return_id text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_pay new_payments%rowtype;
  v_existing uuid;
  v_committed integer;
  v_amount integer;
  v_id uuid;
begin
  select id into v_existing from new_refunds where idempotency_key = p_idempotency_key;
  if v_existing is not null then return v_existing; end if;
  select * into v_pay from new_payments
   where order_id = p_order_id and provider = 'RAZORPAY' and status in ('CAPTURED','REFUND_PENDING','PARTIALLY_REFUNDED')
   order by created_at desc limit 1 for update;
  if not found then return null; end if;  -- nothing was captured -> nothing to refund
  select coalesce(sum(amount_paise),0) into v_committed from new_refunds
   where payment_id = v_pay.id and status <> 'FAILED';
  v_amount := least(p_amount_paise, v_pay.amount_paise - v_committed);
  if v_amount <= 0 then return null; end if;
  insert into new_refunds(order_id, payment_id, user_id, fulfillment_id, return_id, amount_paise, reason,
                          status, idempotency_key, requested_by)
  values (p_order_id, v_pay.id, v_pay.user_id, p_fulfillment_id, p_return_id, v_amount, p_reason,
          'PENDING', p_idempotency_key, auth.uid())
  returning id into v_id;
  update new_payments set status = 'REFUND_PENDING', updated_at = now() where id = v_pay.id and status = 'CAPTURED';
  update customer_orders set payment_status = 'REFUND_PENDING', updated_at = now()
   where id = p_order_id and payment_status in ('PAID','PARTIALLY_REFUNDED');
  insert into new_payment_events(payment_id, order_id, source, event, detail)
  values (v_pay.id, p_order_id, 'refund', 'REFUND_REQUESTED', jsonb_build_object('refundId', v_id, 'amountPaise', v_amount, 'reason', p_reason));
  return v_id;
end;
$$;

-- Rebuild items jsonb + parent status/timestamps from fulfilments (deterministic rollup)
create or replace function public.new_rollup_order(p_order_id text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_status text;
  v_active integer;
  v_all integer;
  v_single record;
begin
  select count(*) filter (where fulfillment_status not in ('CANCELLED','REJECTED','RETURNED')), count(*)
    into v_active, v_all from new_manufacturer_order_fulfillments where order_id = p_order_id;
  if v_all = 0 then return null; end if;
  if v_active = 0 then
    select case
      when bool_and(fulfillment_status = 'CANCELLED') then 'CANCELLED'
      when bool_and(fulfillment_status = 'REJECTED') then 'REJECTED'
      when bool_and(fulfillment_status = 'RETURNED') then 'RETURNED'
      else 'CANCELLED' end into v_status
      from new_manufacturer_order_fulfillments where order_id = p_order_id;
  else
    select case when bool_and(fulfillment_status = 'DELIVERED') then 'DELIVERED' else null end into v_status
      from new_manufacturer_order_fulfillments
     where order_id = p_order_id and fulfillment_status not in ('CANCELLED','REJECTED','RETURNED');
    if v_status is null then
      select fulfillment_status into v_status from new_manufacturer_order_fulfillments
       where order_id = p_order_id and fulfillment_status not in ('CANCELLED','REJECTED','RETURNED','DELIVERED')
       order by case fulfillment_status when 'NEW_ORDER' then 1 when 'CONFIRMED' then 2 when 'PREPARING' then 3
         when 'READY_FOR_DISPATCH' then 4 when 'PICKED_UP' then 5 when 'DISPATCHED' then 5 when 'IN_TRANSIT' then 6
         when 'OUT_FOR_DELIVERY' then 6 when 'DELIVERY_FAILED' then 7 when 'RETURN_REQUESTED' then 8 else 9 end
       limit 1;
    end if;
  end if;
  select courier_partner, tracking_id, dispatch_notes, delivery_confirmation_source, delivery_proof_note
    into v_single from new_manufacturer_order_fulfillments where order_id = p_order_id
   order by created_at limit 1;
  update customer_orders o set
    status = v_status,
    items = coalesce((select jsonb_agg(jsonb_build_object(
        'productId', i.product_id, 'name', i.product_name, 'maker', i.maker, 'sizeLabel', i.size_label,
        'weightGrams', i.weight_grams, 'unitPrice', i.unit_price, 'quantity', i.quantity, 'lineTotal', i.item_subtotal,
        'image', i.image, 'manufacturerId', i.manufacturer_id, 'manufacturerProfileId', i.manufacturer_profile_id,
        'fulfillmentId', i.fulfillment_id, 'routingStatus', i.routing_status, 'batchId', i.batch_id,
        'batchNumber', i.batch_number, 'preservationRecordId', i.preservation_record_id, 'itemStatus', i.item_status,
        'comboId', i.combo_id) order by i.created_at, i.product_id)
      from order_items i where i.order_id = o.id), '[]'::jsonb),
    confirmed_at = coalesce(o.confirmed_at, case when v_status in ('CONFIRMED','PREPARING','READY_FOR_DISPATCH','PICKED_UP','DISPATCHED','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED') then (select min(confirmed_at) from new_manufacturer_order_fulfillments where order_id = o.id) end),
    preparing_at = coalesce(o.preparing_at, (select min(preparing_at) from new_manufacturer_order_fulfillments where order_id = o.id and v_status not in ('NEW_ORDER','CONFIRMED'))),
    ready_for_dispatch_at = coalesce(o.ready_for_dispatch_at, (select min(ready_for_dispatch_at) from new_manufacturer_order_fulfillments where order_id = o.id and v_status not in ('NEW_ORDER','CONFIRMED','PREPARING'))),
    picked_up_at = coalesce(o.picked_up_at, (select min(picked_up_at) from new_manufacturer_order_fulfillments where order_id = o.id)),
    dispatched_at = coalesce(o.dispatched_at, (select min(dispatched_at) from new_manufacturer_order_fulfillments where order_id = o.id and v_status in ('DISPATCHED','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','DELIVERY_FAILED','PICKED_UP'))),
    out_for_delivery_at = coalesce(o.out_for_delivery_at, (select min(out_for_delivery_at) from new_manufacturer_order_fulfillments where order_id = o.id and v_status in ('OUT_FOR_DELIVERY','DELIVERED','IN_TRANSIT'))),
    delivered_at = case when v_status = 'DELIVERED' then coalesce(o.delivered_at, (select max(delivered_at) from new_manufacturer_order_fulfillments where order_id = o.id)) else o.delivered_at end,
    cancelled_at = case when v_status = 'CANCELLED' then coalesce(o.cancelled_at, now()) else o.cancelled_at end,
    rejected_at = case when v_status = 'REJECTED' then coalesce(o.rejected_at, now()) else o.rejected_at end,
    courier_partner = case when o.fulfillment_count = 1 then v_single.courier_partner else o.courier_partner end,
    tracking_id = case when o.fulfillment_count = 1 then v_single.tracking_id else o.tracking_id end,
    dispatch_notes = case when o.fulfillment_count = 1 then v_single.dispatch_notes else o.dispatch_notes end,
    delivery_confirmation_source = case when o.fulfillment_count = 1 then v_single.delivery_confirmation_source else o.delivery_confirmation_source end,
    delivery_proof_note = case when o.fulfillment_count = 1 then v_single.delivery_proof_note else o.delivery_proof_note end,
    updated_at = now()
  where o.id = p_order_id;
  if v_status in ('CANCELLED','REJECTED') then
    perform new_release_order_slot(p_order_id);
  end if;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------
-- PLACE ORDER
-- payload: { items:[{productId,sizeLabel,quantity}], addressId?, address?, paymentMethod,
--            promoCode?, deliverySlot:'morning'|'evening', idempotencyKey }
-- Client-sent prices, names and totals are IGNORED.
-- ---------------------------------------------------------------------------
create or replace function public.new_place_order(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_key text := nullif(btrim(coalesce(p_payload->>'idempotencyKey','')), '');
  v_method text := coalesce(p_payload->>'paymentMethod', '');
  v_window text := lower(coalesce(nullif(p_payload->>'deliverySlot',''), 'morning'));
  v_existing customer_orders%rowtype;
  v_settings new_checkout_settings%rowtype;
  v_profile customer_profiles%rowtype;
  v_email text;
  v_addr customer_addresses%rowtype;
  v_address text;
  v_snapshot jsonb;
  v_promo text := upper(nullif(btrim(coalesce(p_payload->>'promoCode','')), ''));
  v_pct numeric := 0;
  v_today date := new_ist_today();
  v_slot_date date;
  v_seq bigint;
  v_order_id text;
  v_order_number text;
  v_lines jsonb := '[]'::jsonb;
  v_item jsonb;
  v_pid text; v_size text; v_qty integer;
  v_prod customer_products%rowtype;
  v_combo new_combo_offers%rowtype;
  v_sz jsonb;
  v_mfg uuid;
  v_comp record;
  v_comp_total integer; v_comp_alloc integer; v_comp_n integer; v_comp_i integer; v_share integer;
  r record;
  v_subtotal integer := 0; v_discount integer; v_tax integer; v_delivery integer; v_total integer;
  v_mfg_count integer;
  v_f_i integer := 0; v_f_disc integer; v_f_tax integer; v_f_del integer;
  v_disc_left integer; v_tax_left integer;
  v_fid uuid;
  v_awaiting boolean;
  v_expected text;
  v_attempt integer;
begin
  if v_uid is null then raise exception 'Please sign in to place an order.' using errcode = '28000'; end if;
  if v_key is null or length(v_key) > 120 then raise exception 'A checkout idempotency key is required.' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtext('new_place_order:' || v_uid::text));
  select * into v_existing from customer_orders where user_id = v_uid and idempotency_key = v_key;
  if found then
    return jsonb_build_object('ok', true, 'duplicate', true, 'orderId', v_existing.id, 'orderNumber', v_existing.order_number,
      'total', v_existing.total, 'totalPaise', v_existing.total * 100, 'paymentMethod', v_existing.payment_method,
      'razorpayOrderId', v_existing.razorpay_order_id);
  end if;

  if v_method not in ('Cash on Delivery', 'Razorpay') then
    raise exception 'Unsupported payment method.' using errcode = '22023';
  end if;
  if v_window not in ('morning', 'evening') then
    raise exception 'Choose a valid delivery window.' using errcode = '22023';
  end if;
  select * into v_profile from customer_profiles where id = v_uid;
  if not found then raise exception 'A customer profile is required to place orders.' using errcode = '42501'; end if;
  select email into v_email from auth.users where id = v_uid;
  select * into v_settings from new_checkout_settings where id;

  -- Address snapshot (owned address preferred; free-text accepted only if non-empty)
  if nullif(p_payload->>'addressId', '') is not null then
    select * into v_addr from customer_addresses where user_id = v_uid and id = p_payload->>'addressId';
    if not found then raise exception 'Delivery address not found in your account.' using errcode = '42501'; end if;
    v_address := btrim(v_addr.line1 || case when v_addr.line2 <> '' then ', ' || v_addr.line2 else '' end);
    v_snapshot := jsonb_build_object('source', 'customer_addresses', 'addressId', v_addr.id, 'label', v_addr.label,
                                     'line1', v_addr.line1, 'line2', v_addr.line2, 'capturedAt', now());
  else
    v_address := btrim(coalesce(p_payload->>'address', ''));
    if length(v_address) < 8 then raise exception 'Please add a delivery address before checkout.' using errcode = '22023'; end if;
    v_snapshot := jsonb_build_object('source', 'checkout_text', 'text', v_address, 'capturedAt', now());
  end if;

  if v_promo is not null then
    select discount_percent into v_pct from new_promo_codes
     where code = v_promo and is_active and (valid_from is null or valid_from <= now()) and (valid_until is null or valid_until > now());
    if not found then raise exception 'Promo code % is not valid.', v_promo using errcode = '22023'; end if;
  end if;

  if jsonb_typeof(p_payload->'items') is distinct from 'array' or jsonb_array_length(p_payload->'items') = 0 then
    raise exception 'Your cart is empty.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_payload->'items') > 30 then
    raise exception 'Too many cart lines.' using errcode = '22023';
  end if;

  -- Expand + price every line from the catalogue
  for v_item in select * from jsonb_array_elements(p_payload->'items') loop
    v_pid := v_item->>'productId';
    v_size := v_item->>'sizeLabel';
    begin
      v_qty := (v_item->>'quantity')::integer;
    exception when others then
      raise exception 'Invalid quantity.' using errcode = '22023';
    end;
    if v_qty is null or v_qty < 1 or v_qty > 20 then raise exception 'Quantity must be between 1 and 20.' using errcode = '22023'; end if;

    select * into v_combo from new_combo_offers where id = v_pid and is_active;
    if found then
      if v_size is distinct from v_combo.size_label then raise exception 'Invalid combo size.' using errcode = '22023'; end if;
      select coalesce(sum((s->>'price')::int), 0), count(*) into v_comp_total, v_comp_n
        from new_combo_offer_items ci join customer_products cp on cp.id = ci.product_id
        cross join lateral jsonb_array_elements(cp.sizes) s
       where ci.combo_id = v_combo.id and s->>'label' = ci.size_label;
      if v_comp_n = 0 or v_comp_total <= 0 then raise exception 'Combo % is not configured.', v_combo.title using errcode = '22023'; end if;
      v_comp_alloc := 0; v_comp_i := 0;
      for v_comp in select ci.*, cp.name, cp.maker, cp.image, cp.is_active, cp.manual_out_of_stock,
                           (s->>'price')::int as list_price, coalesce((s->>'grams')::int, 0) as grams
                      from new_combo_offer_items ci join customer_products cp on cp.id = ci.product_id
                      cross join lateral jsonb_array_elements(cp.sizes) s
                     where ci.combo_id = v_combo.id and s->>'label' = ci.size_label
                     order by ci.product_id loop
        v_comp_i := v_comp_i + 1;
        if v_comp.quantity <> 1 then raise exception 'Combo components must be single jars.' using errcode = '22023'; end if;
        if not v_comp.is_active or v_comp.manual_out_of_stock then
          raise exception '% (in %) is currently out of stock.', v_comp.name, v_combo.title using errcode = 'P0001';
        end if;
        select manufacturer_id into v_mfg from new_product_manufacturer_map where product_id = v_comp.product_id;
        if v_mfg is null then raise exception '% is not available for delivery yet.', v_comp.name using errcode = 'P0001'; end if;
        if v_comp_i = v_comp_n then
          v_share := v_combo.offer_price - v_comp_alloc;
        else
          v_share := round(v_combo.offer_price::numeric * v_comp.list_price / v_comp_total);
          v_comp_alloc := v_comp_alloc + v_share;
        end if;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('productId', v_comp.product_id, 'sizeLabel', v_comp.size_label,
          'quantity', v_qty, 'unitPrice', v_share, 'name', v_comp.name, 'maker', v_comp.maker, 'image', v_comp.image,
          'grams', v_comp.grams, 'manufacturerId', v_mfg, 'comboId', v_combo.id));
      end loop;
      continue;
    end if;

    select * into v_prod from customer_products where id = v_pid and is_active;
    if not found then raise exception 'A product in your cart is no longer sold.' using errcode = 'P0001'; end if;
    select s into v_sz from jsonb_array_elements(v_prod.sizes) s where s->>'label' = v_size limit 1;
    if v_sz is null then raise exception 'Size % is not offered for %.', v_size, v_prod.name using errcode = '22023'; end if;
    if v_prod.manual_out_of_stock then raise exception '% is currently out of stock.', v_prod.name using errcode = 'P0001'; end if;
    select manufacturer_id into v_mfg from new_product_manufacturer_map where product_id = v_prod.id;
    if v_mfg is null then raise exception '% is not available for delivery yet.', v_prod.name using errcode = 'P0001'; end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('productId', v_prod.id, 'sizeLabel', v_size, 'quantity', v_qty,
      'unitPrice', (v_sz->>'price')::int, 'name', v_prod.name, 'maker', v_prod.maker, 'image', v_prod.image,
      'grams', coalesce((v_sz->>'grams')::int, 0), 'manufacturerId', v_mfg, 'comboId', null));
  end loop;

  -- Reserve stock atomically (row locks in deterministic order; check constraint forbids negatives)
  for r in select l->>'productId' as product_id, l->>'sizeLabel' as size_label, (l->>'manufacturerId')::uuid as manufacturer_id,
                  sum((l->>'quantity')::int) as qty, min(l->>'name') as name
             from jsonb_array_elements(v_lines) l
            group by 1, 2, 3 order by 1, 2 loop
    update new_product_inventory set available_jars = available_jars - r.qty, reserved_jars = reserved_jars + r.qty, updated_at = now()
     where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_id
       and available_jars >= r.qty;
    if not found then
      raise exception 'Only limited stock is left for % (%). Please reduce the quantity.', r.name, r.size_label using errcode = 'P0001';
    end if;
  end loop;

  -- Trusted totals
  select coalesce(sum((l->>'unitPrice')::int * (l->>'quantity')::int), 0) into v_subtotal from jsonb_array_elements(v_lines) l;
  v_discount := round(v_subtotal * coalesce(v_pct, 0) / 100.0);
  v_tax := round(greatest(v_subtotal - v_discount, 0) * v_settings.tax_rate);
  v_delivery := v_settings.delivery_charge;
  v_total := greatest(v_subtotal - v_discount, 0) + v_tax + v_delivery;
  if v_total <= 0 then raise exception 'Order total must be positive.' using errcode = '22023'; end if;

  -- Delivery slot booking (no overbooking: conditional increment + CHECK booked <= capacity)
  insert into new_delivery_slots(slot_date, slot_window, capacity)
  select v_today + v_settings.min_delivery_lead_days + g, v_window, v_settings.slot_capacity_default
    from generate_series(0, 13) g
  on conflict do nothing;
  v_slot_date := null;
  for v_attempt in 1..14 loop
    update new_delivery_slots set booked = booked + 1, updated_at = now()
     where slot_window = v_window and slot_date = (
       select slot_date from new_delivery_slots
        where slot_window = v_window and slot_date >= v_today + v_settings.min_delivery_lead_days and booked < capacity
        order by slot_date limit 1)
       and booked < capacity
    returning slot_date into v_slot_date;
    exit when v_slot_date is not null;
  end loop;
  if v_slot_date is null then raise exception 'No delivery slots are available in the next two weeks for this window.' using errcode = 'P0001'; end if;
  v_expected := to_char(v_slot_date, 'DD Mon YYYY') || ', ' || new_slot_label(v_window);

  -- Order header
  v_seq := nextval('new_customer_order_seq');
  v_order_id := 'PP-C-' || v_seq;
  v_order_number := 'PP-' || v_seq;
  v_awaiting := (v_method = 'Razorpay');
  select count(distinct l->>'manufacturerId') into v_mfg_count from jsonb_array_elements(v_lines) l;

  insert into customer_orders(id, user_id, customer_profile_id, order_number, invoice_number, checkout_group_id, idempotency_key,
    status, payment_method, payment_status, awaiting_payment, payment_expires_at, address, address_snapshot,
    delivery_slot_date, delivery_slot_window, date_label, expected_date, items, subtotal, delivery_charge, discount, tax, total,
    promo_code, tax_rate, customer_name, customer_phone, customer_email, routing_status, fulfillment_count)
  values (v_order_id, v_uid, v_uid, v_order_number, 'INV-' || v_order_number, 'CHK-' || v_seq, v_key,
    'NEW_ORDER', v_method, case when v_awaiting then 'PENDING' else 'UNPAID' end, v_awaiting,
    case when v_awaiting then now() + interval '30 minutes' end, v_address, v_snapshot,
    v_slot_date, v_window, to_char(now() at time zone 'Asia/Kolkata', 'DD Mon YYYY'), v_expected, '[]'::jsonb,
    v_subtotal, v_delivery, v_discount, v_tax, v_total, v_promo, v_settings.tax_rate,
    coalesce(nullif(v_profile.full_name, ''), 'Customer'), coalesce(v_profile.mobile, ''), coalesce(v_email, ''),
    'ROUTED', v_mfg_count);

  -- One fulfilment per responsible manufacturer, with pro-rated discount/tax
  v_disc_left := v_discount; v_tax_left := v_tax;
  for r in select (l->>'manufacturerId')::uuid as manufacturer_id,
                  sum((l->>'unitPrice')::int * (l->>'quantity')::int) as f_sub,
                  sum((l->>'quantity')::int) as f_items,
                  sum((l->>'grams')::int * (l->>'quantity')::int) as f_grams
             from jsonb_array_elements(v_lines) l group by 1 order by 1 loop
    v_f_i := v_f_i + 1;
    if v_f_i = v_mfg_count then
      v_f_disc := v_disc_left; v_f_tax := v_tax_left;
    else
      v_f_disc := round(v_discount::numeric * r.f_sub / nullif(v_subtotal, 0));
      v_f_tax := round(v_tax::numeric * r.f_sub / nullif(v_subtotal, 0));
      v_disc_left := v_disc_left - v_f_disc; v_tax_left := v_tax_left - v_f_tax;
    end if;
    v_f_del := case when v_f_i = 1 then v_delivery else 0 end;
    insert into new_manufacturer_order_fulfillments(order_id, order_number, manufacturer_id, manufacturer_profile_id,
      manufacturer_name, routing_status, fulfillment_status, visible_to_manufacturer, item_count, total_weight_grams,
      subtotal, discount, tax, delivery_charge, total, customer_name, customer_phone, delivery_address,
      delivery_slot_date, delivery_slot_window, expected_delivery_date)
    select v_order_id, v_order_number, r.manufacturer_id, r.manufacturer_id,
      coalesce(nullif(mp.company_name, ''), 'PicklePro Manufacturer'), 'ROUTED', 'NEW_ORDER', not v_awaiting,
      r.f_items, r.f_grams, r.f_sub, v_f_disc, v_f_tax, v_f_del, greatest(r.f_sub - v_f_disc, 0) + v_f_tax + v_f_del,
      coalesce(nullif(v_profile.full_name, ''), 'Customer'), coalesce(v_profile.mobile, ''), v_address,
      v_slot_date, v_window, v_expected
      from manufacturer_profiles mp where mp.id = r.manufacturer_id
    returning id into v_fid;

    insert into order_items(order_id, fulfillment_id, product_id, combo_id, size_label, product_name, maker, unit_price,
      quantity, item_subtotal, weight_grams, image, manufacturer_id, manufacturer_profile_id, routing_status, item_status, stock_state)
    select v_order_id, v_fid, l->>'productId', l->>'comboId', l->>'sizeLabel', l->>'name', l->>'maker', (l->>'unitPrice')::int,
      (l->>'quantity')::int, (l->>'unitPrice')::int * (l->>'quantity')::int, (l->>'grams')::int, l->>'image',
      r.manufacturer_id, r.manufacturer_id, 'ROUTED', 'NEW_ORDER', 'RESERVED'
      from jsonb_array_elements(v_lines) l where (l->>'manufacturerId')::uuid = r.manufacturer_id;

    insert into new_inventory_movements(product_id, size_label, manufacturer_id, movement, quantity, order_id, actor_user_id)
    select l->>'productId', l->>'sizeLabel', r.manufacturer_id, 'RESERVE', (l->>'quantity')::int, v_order_id, v_uid
      from jsonb_array_elements(v_lines) l where (l->>'manufacturerId')::uuid = r.manufacturer_id;

    if not v_awaiting then
      perform new_notify(r.manufacturer_id, 'manufacturer', 'ORDER_NEW', 'New customer order ' || v_order_number,
        'A new Cash on Delivery order is waiting for your confirmation.', 'receipt-outline',
        '/manufacturer/newCustomerOrderDetails?orderId=' || v_order_id || '&fulfillmentId=' || v_fid, v_order_id,
        'order_new:' || v_fid);
    end if;
  end loop;

  update customer_orders set manufacturer_id = case when v_mfg_count = 1 then (select manufacturer_id from new_manufacturer_order_fulfillments where order_id = v_order_id) end,
    manufacturer_profile_id = case when v_mfg_count = 1 then (select manufacturer_id from new_manufacturer_order_fulfillments where order_id = v_order_id) end,
    manufacturer_name = case when v_mfg_count = 1 then (select manufacturer_name from new_manufacturer_order_fulfillments where order_id = v_order_id) else v_mfg_count || ' Manufacturers' end
   where id = v_order_id;
  perform new_rollup_order(v_order_id);

  insert into new_order_status_history(order_id, from_status, to_status, actor_role, actor_user_id, notes, metadata)
  values (v_order_id, null, 'NEW_ORDER', 'customer', v_uid,
          case when v_awaiting then 'Order created — awaiting online payment' else 'Order placed (Cash on Delivery)' end,
          jsonb_build_object('paymentMethod', v_method, 'deliverySlot', v_slot_date || ' ' || v_window));

  if not v_awaiting then
    insert into new_payments(order_id, user_id, provider, amount_paise, status)
    values (v_order_id, v_uid, 'COD', v_total * 100, 'PENDING_COLLECTION');
    insert into new_payment_events(order_id, source, event, detail)
    values (v_order_id, 'cod', 'COD_ORDER_PLACED', jsonb_build_object('amountPaise', v_total * 100));
    delete from customer_cart_items c
     where c.user_id = v_uid
       and exists (select 1 from jsonb_array_elements(p_payload->'items') x
                    where x->>'productId' = c.product_id and x->>'sizeLabel' = c.size_label);
    perform new_notify(v_uid, 'customer', 'ORDER_PLACED', 'Order ' || v_order_number || ' placed',
      'Pay ₹' || v_total || ' in cash on delivery. Expected: ' || v_expected || '.', 'bag-check-outline',
      '/customer/order/' || v_order_id, v_order_id, 'order_placed:' || v_order_id);
  end if;

  return jsonb_build_object('ok', true, 'duplicate', false, 'orderId', v_order_id, 'orderNumber', v_order_number,
    'total', v_total, 'totalPaise', v_total * 100, 'paymentMethod', v_method, 'deliverySlotDate', v_slot_date,
    'deliverySlotWindow', v_window, 'razorpayOrderId', null);
end;
$$;

-- ---------------------------------------------------------------------------
-- CUSTOMER CANCELLATION (policy: only while every allocation is NEW_ORDER/CONFIRMED)
-- ---------------------------------------------------------------------------
create or replace function public.new_customer_cancel_order(p_order_id text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  o customer_orders%rowtype;
  f record;
  v_allowed text[];
  v_refund uuid;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_uid is null then raise exception 'Please sign in to cancel an order.' using errcode = '28000'; end if;
  if length(v_reason) < 3 then raise exception 'Please tell us why you are cancelling.' using errcode = '22023'; end if;
  select * into o from customer_orders where id = p_order_id for update;
  if not found or o.user_id <> v_uid then raise exception 'Order not found.' using errcode = 'P0002'; end if;
  select cancellation_allowed_statuses into v_allowed from new_checkout_settings where id;
  if o.status = 'CANCELLED' then
    return jsonb_build_object('ok', true, 'orderId', o.id, 'alreadyCancelled', true);
  end if;
  if exists (select 1 from new_manufacturer_order_fulfillments
              where order_id = o.id and fulfillment_status not in ('CANCELLED','REJECTED')
                and not (fulfillment_status = any (v_allowed))) then
    raise exception 'This order can no longer be cancelled because preparation has started.' using errcode = 'P0001';
  end if;

  for f in select * from new_manufacturer_order_fulfillments
            where order_id = o.id and fulfillment_status not in ('CANCELLED','REJECTED') for update loop
    update new_manufacturer_order_fulfillments set fulfillment_status = 'CANCELLED', cancelled_at = now(), updated_at = now()
     where id = f.id;
    update order_items set item_status = 'CANCELLED' where fulfillment_id = f.id;
    perform new_release_order_stock(o.id, f.id);
    insert into new_order_status_history(order_id, fulfillment_id, from_status, to_status, actor_role, actor_user_id, notes)
    values (o.id, f.id, f.fulfillment_status, 'CANCELLED', 'customer', v_uid, v_reason);
    if f.visible_to_manufacturer then
      perform new_notify(f.manufacturer_id, 'manufacturer', 'ORDER_CANCELLED', 'Order ' || o.order_number || ' cancelled by customer',
        'Reason: ' || v_reason, 'close-circle-outline',
        '/manufacturer/newCustomerOrderDetails?orderId=' || o.id || '&fulfillmentId=' || f.id, o.id, 'order_cancelled:' || f.id);
    end if;
  end loop;

  update customer_orders set cancel_reason = v_reason, cancelled_by = 'customer', updated_at = now() where id = o.id;
  perform new_rollup_order(o.id);

  if o.payment_status in ('PAID','PARTIALLY_REFUNDED') then
    v_refund := new_request_refund(o.id, o.total * 100, 'Customer cancellation: ' || v_reason, 'cancel:' || o.id);
  elsif o.awaiting_payment then
    update customer_orders set awaiting_payment = false,
      payment_status = case when payment_status = 'AUTHORIZED' then 'AUTHORIZED' else 'CANCELLED' end where id = o.id;
    update new_payments set status = 'CANCELLED', updated_at = now() where order_id = o.id and status = 'CREATED';
  else
    update new_payments set status = 'CANCELLED', updated_at = now() where order_id = o.id and status = 'PENDING_COLLECTION';
  end if;

  perform new_notify(v_uid, 'customer', 'ORDER_CANCELLED', 'Order ' || o.order_number || ' cancelled',
    case when v_refund is not null then 'Your refund has been requested from the payment provider. We will notify you once it is confirmed.'
         else 'Your order has been cancelled.' end,
    'close-circle-outline', '/customer/order/' || o.id, o.id, 'order_cancelled_customer:' || o.id);

  return jsonb_build_object('ok', true, 'orderId', o.id, 'refundId', v_refund);
end;
$$;

-- ---------------------------------------------------------------------------
-- MANUFACTURER / ADMIN FULFILMENT TRANSITIONS
-- payload: { reason?, rejectionReason?, courierPartner?, trackingId?, dispatchNotes?,
--            deliveryConfirmationSource?, deliveryProofNote? }
-- ---------------------------------------------------------------------------
create or replace function public.new_update_fulfillment_status(p_fulfillment_id uuid, p_to_status text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  f new_manufacturer_order_fulfillments%rowtype;
  o customer_orders%rowtype;
  v_role text;
  v_to text := upper(btrim(coalesce(p_to_status, '')));
  v_allowed text[];
  v_reason text := btrim(coalesce(p_payload->>'rejectionReason', p_payload->>'reason', p_payload->>'dispatchNotes', ''));
  v_src text := upper(nullif(btrim(coalesce(p_payload->>'deliveryConfirmationSource', '')), ''));
  v_parent text;
  v_refund uuid;
  v_label text;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED' using errcode = '28000'; end if;
  select * into f from new_manufacturer_order_fulfillments where id = p_fulfillment_id for update;
  if not found then raise exception 'Order allocation not found.' using errcode = 'P0002'; end if;
  if f.manufacturer_id = v_uid and public.is_approved_manufacturer() and f.visible_to_manufacturer then
    v_role := 'manufacturer';
  elsif public.is_admin() then
    v_role := 'admin';
  else
    raise exception 'You are not allowed to update this order.' using errcode = '42501';
  end if;
  select * into o from customer_orders where id = f.order_id for update;
  if o.awaiting_payment then raise exception 'This order is still awaiting payment.' using errcode = 'P0001'; end if;

  v_allowed := case f.fulfillment_status
    when 'NEW_ORDER' then array['CONFIRMED','REJECTED','CANCELLED']
    when 'CONFIRMED' then array['PREPARING','CANCELLED']
    when 'PREPARING' then array['READY_FOR_DISPATCH']
    when 'READY_FOR_DISPATCH' then array['PICKED_UP','DISPATCHED']
    when 'PICKED_UP' then array['IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERY_FAILED']
    when 'DISPATCHED' then array['IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERY_FAILED']
    when 'IN_TRANSIT' then array['DELIVERED','DELIVERY_FAILED']
    when 'OUT_FOR_DELIVERY' then array['DELIVERED','DELIVERY_FAILED']
    when 'DELIVERY_FAILED' then array['IN_TRANSIT','OUT_FOR_DELIVERY','RETURNED']
    when 'RETURN_REQUESTED' then array['RETURNED']
    else array[]::text[] end;
  if f.fulfillment_status = v_to then
    raise exception 'Order is already in % status.', v_to using errcode = 'P0001';
  end if;
  if not (v_to = any (v_allowed)) then
    raise exception 'Invalid status transition from % to %.', f.fulfillment_status, v_to using errcode = 'P0001';
  end if;
  if v_to in ('REJECTED','CANCELLED') and length(v_reason) < 3 then
    raise exception 'A reason is required to % this order.', lower(v_to) using errcode = '22023';
  end if;
  if v_to = 'DELIVERED' and coalesce(v_src, '') not in ('MANUFACTURER_DIRECT','COURIER_CONFIRMED') then
    raise exception 'Delivery confirmation source (Manufacturer Direct or Courier Confirmed) is required.' using errcode = '22023';
  end if;
  if v_to = 'DISPATCHED' and nullif(btrim(coalesce(p_payload->>'courierPartner', f.courier_partner, '')), '') is null then
    raise exception 'Courier partner / shipment details are required to mark an order Dispatched.' using errcode = '22023';
  end if;

  update new_manufacturer_order_fulfillments set
    fulfillment_status = v_to,
    rejection_reason = case when v_to = 'REJECTED' then v_reason else rejection_reason end,
    courier_partner = coalesce(nullif(btrim(p_payload->>'courierPartner'), ''), courier_partner),
    tracking_id = coalesce(nullif(btrim(p_payload->>'trackingId'), ''), tracking_id),
    dispatch_notes = coalesce(nullif(btrim(p_payload->>'dispatchNotes'), ''), dispatch_notes),
    delivery_confirmation_source = coalesce(v_src, delivery_confirmation_source),
    delivery_proof_note = coalesce(nullif(btrim(p_payload->>'deliveryProofNote'), ''), delivery_proof_note),
    confirmed_at = case when v_to = 'CONFIRMED' then now() else confirmed_at end,
    preparing_at = case when v_to = 'PREPARING' then now() else preparing_at end,
    ready_for_dispatch_at = case when v_to = 'READY_FOR_DISPATCH' then now() else ready_for_dispatch_at end,
    picked_up_at = case when v_to = 'PICKED_UP' then now() else picked_up_at end,
    dispatched_at = case when v_to = 'DISPATCHED' then now() else dispatched_at end,
    out_for_delivery_at = case when v_to in ('OUT_FOR_DELIVERY','IN_TRANSIT') then now() else out_for_delivery_at end,
    delivered_at = case when v_to = 'DELIVERED' then now() else delivered_at end,
    cancelled_at = case when v_to = 'CANCELLED' then now() else cancelled_at end,
    rejected_at = case when v_to = 'REJECTED' then now() else rejected_at end,
    returned_at = case when v_to = 'RETURNED' then now() else returned_at end,
    updated_at = now()
  where id = f.id;
  update order_items set item_status = v_to where fulfillment_id = f.id;

  if v_to in ('REJECTED','CANCELLED') then
    perform new_release_order_stock(o.id, f.id);
  elsif v_to in ('PICKED_UP','DISPATCHED','DELIVERED') then
    perform new_finalize_order_stock(o.id, f.id);
  end if;

  insert into new_order_status_history(order_id, fulfillment_id, from_status, to_status, actor_role, actor_user_id, notes, metadata)
  values (o.id, f.id, f.fulfillment_status, v_to, v_role, v_uid,
          nullif(case when v_to in ('REJECTED','CANCELLED') then v_reason else coalesce(p_payload->>'dispatchNotes', p_payload->>'deliveryProofNote') end, ''),
          jsonb_strip_nulls(jsonb_build_object('courierPartner', p_payload->>'courierPartner', 'trackingId', p_payload->>'trackingId',
            'deliveryConfirmationSource', v_src)));

  v_parent := new_rollup_order(o.id);

  if v_to in ('REJECTED','CANCELLED') and o.payment_status in ('PAID','PARTIALLY_REFUNDED','REFUND_PENDING') then
    v_refund := new_request_refund(o.id, f.total * 100,
      case when v_to = 'REJECTED' then 'Rejected by manufacturer: ' else 'Cancelled by manufacturer: ' end || v_reason,
      lower(v_to) || ':' || f.id, f.id);
  end if;

  v_label := initcap(replace(lower(v_to), '_', ' '));
  perform new_notify(o.user_id, 'customer', 'ORDER_STATUS', 'Order ' || o.order_number || ': ' || v_label,
    case
      when v_to = 'REJECTED' then f.manufacturer_name || ' could not fulfil part of your order. Reason: ' || v_reason ||
        case when v_refund is not null then '. A refund for those items has been requested.' else '' end
      when v_to = 'CANCELLED' then 'Part of your order was cancelled. Reason: ' || v_reason
      when v_to = 'DISPATCHED' then 'Shipped via ' || coalesce(nullif(p_payload->>'courierPartner', ''), f.courier_partner, 'courier') ||
        coalesce(' · Tracking ' || nullif(p_payload->>'trackingId', ''), '')
      else 'Your order status is now ' || v_label || '.' end,
    case when v_to in ('REJECTED','CANCELLED') then 'alert-circle-outline' when v_to = 'DELIVERED' then 'checkmark-done-outline' else 'cube-outline' end,
    '/customer/tracking/' || o.id, o.id, 'status:' || f.id || ':' || v_to);

  return jsonb_build_object('ok', true, 'orderId', o.id, 'fulfillmentId', f.id, 'status', v_to, 'parentStatus', v_parent, 'refundId', v_refund);
end;
$$;

-- ---------------------------------------------------------------------------
-- Batch numbers for own items (manufacturer)
-- assignments: [{ productId, sizeLabel?, batchNumber, batchId?, preservationRecordId? }]
-- ---------------------------------------------------------------------------
create or replace function public.new_assign_order_batches(p_fulfillment_id uuid, p_assignments jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  f new_manufacturer_order_fulfillments%rowtype;
  a jsonb;
  n integer := 0;
  c integer;
begin
  select * into f from new_manufacturer_order_fulfillments where id = p_fulfillment_id for update;
  if not found or not ((f.manufacturer_id = v_uid and f.visible_to_manufacturer and public.is_approved_manufacturer()) or public.is_admin()) then
    raise exception 'You are not allowed to update this order.' using errcode = '42501';
  end if;
  if f.fulfillment_status in ('CANCELLED','REJECTED','DELIVERED','RETURNED') then
    raise exception 'Batches cannot be changed for a % order.', f.fulfillment_status using errcode = 'P0001';
  end if;
  for a in select * from jsonb_array_elements(coalesce(p_assignments, '[]'::jsonb)) loop
    if length(btrim(coalesce(a->>'batchNumber', ''))) < 2 then
      raise exception 'Batch number is required.' using errcode = '22023';
    end if;
    update order_items set batch_number = btrim(a->>'batchNumber'), batch_id = nullif(a->>'batchId', ''),
      preservation_record_id = nullif(a->>'preservationRecordId', '')
     where fulfillment_id = f.id and product_id = a->>'productId'
       and (nullif(a->>'sizeLabel', '') is null or size_label = a->>'sizeLabel');
    get diagnostics c = row_count;
    if c = 0 then raise exception 'Product % is not part of your allocation.', a->>'productId' using errcode = '22023'; end if;
    n := n + c;
    insert into new_batch_allocations(order_id, order_number, fulfillment_id, manufacturer_id, batch_code, production_batch_id,
      preservation_record_id, product_id, product_name, allocated_quantity_kg)
    select f.order_id, f.order_number, f.id, f.manufacturer_id, btrim(a->>'batchNumber'), nullif(a->>'batchId', ''),
      nullif(a->>'preservationRecordId', ''), i.product_id, i.product_name, sum(i.quantity * i.weight_grams) / 1000.0
      from order_items i where i.fulfillment_id = f.id and i.product_id = a->>'productId'
       and (nullif(a->>'sizeLabel', '') is null or i.size_label = a->>'sizeLabel')
     group by i.product_id, i.product_name;
  end loop;
  perform new_rollup_order(f.order_id);
  return jsonb_build_object('ok', true, 'updatedItems', n);
end;
$$;

-- ---------------------------------------------------------------------------
-- PAYMENT STATE (service_role only — called by Edge Functions after provider verification)
-- ---------------------------------------------------------------------------
create or replace function public.new_attach_razorpay_order(p_order_id text, p_razorpay_order_id text, p_amount_paise integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o customer_orders%rowtype;
begin
  select * into o from customer_orders where id = p_order_id for update;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if o.payment_method <> 'Razorpay' then raise exception 'Not an online-payment order' using errcode = '22023'; end if;
  if p_amount_paise <> o.total * 100 then raise exception 'Amount mismatch' using errcode = '22023'; end if;
  if o.razorpay_order_id is not null then
    return jsonb_build_object('ok', true, 'razorpayOrderId', o.razorpay_order_id, 'existing', true);
  end if;
  update customer_orders set razorpay_order_id = p_razorpay_order_id, updated_at = now() where id = o.id;
  insert into new_payments(order_id, user_id, provider, razorpay_order_id, amount_paise, status)
  values (o.id, o.user_id, 'RAZORPAY', p_razorpay_order_id, p_amount_paise, 'CREATED');
  insert into new_payment_events(order_id, source, event, detail)
  values (o.id, 'create', 'RAZORPAY_ORDER_CREATED', jsonb_build_object('razorpayOrderId', p_razorpay_order_id, 'amountPaise', p_amount_paise));
  return jsonb_build_object('ok', true, 'razorpayOrderId', p_razorpay_order_id, 'existing', false);
end;
$$;

-- Only called once the provider has confirmed status=captured for this order and amount.
create or replace function public.new_mark_order_paid(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer,
  p_method text, p_source text, p_signature_verified boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o customer_orders%rowtype;
  p new_payments%rowtype;
  f record;
  v_refund uuid;
begin
  select * into o from customer_orders where razorpay_order_id = p_razorpay_order_id for update;
  if not found then raise exception 'Unknown Razorpay order' using errcode = 'P0002'; end if;
  select * into p from new_payments where razorpay_order_id = p_razorpay_order_id for update;
  if p_amount_paise <> o.total * 100 or p_amount_paise <> p.amount_paise then
    insert into new_payment_events(payment_id, order_id, source, event, detail)
    values (p.id, o.id, p_source, 'AMOUNT_MISMATCH', jsonb_build_object('captured', p_amount_paise, 'expected', o.total * 100));
    raise exception 'Captured amount does not match the order total' using errcode = '22023';
  end if;
  if p.status in ('CAPTURED','REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED') then
    if p.signature_verified is false and p_signature_verified then
      update new_payments set signature_verified = true where id = p.id;
    end if;
    return jsonb_build_object('ok', true, 'orderId', o.id, 'paymentStatus', o.payment_status, 'alreadyProcessed', true);
  end if;

  update new_payments set status = 'CAPTURED', razorpay_payment_id = p_razorpay_payment_id, method = p_method,
    signature_verified = signature_verified or p_signature_verified, captured_at = now(), updated_at = now(),
    error_code = null, error_description = null
   where id = p.id;
  insert into new_payment_events(payment_id, order_id, source, event, detail)
  values (p.id, o.id, p_source, 'PAYMENT_CAPTURED', jsonb_build_object('razorpayPaymentId', p_razorpay_payment_id, 'amountPaise', p_amount_paise, 'method', p_method));

  if o.status in ('CANCELLED','REJECTED') then
    -- Money arrived after the order expired / was cancelled: refund it, do not resurrect the order.
    update customer_orders set awaiting_payment = false, razorpay_payment_id = p_razorpay_payment_id,
      transaction_ref = p_razorpay_payment_id, payment_status = 'PAID', updated_at = now() where id = o.id;
    v_refund := new_request_refund(o.id, p_amount_paise, 'Payment captured after the order was cancelled', 'late-capture:' || p.id);
    return jsonb_build_object('ok', true, 'orderId', o.id, 'paymentStatus', 'REFUND_PENDING', 'refundId', v_refund, 'orderCancelled', true);
  end if;

  update customer_orders set payment_status = 'PAID', awaiting_payment = false, payment_expires_at = null,
    razorpay_payment_id = p_razorpay_payment_id, transaction_ref = p_razorpay_payment_id, updated_at = now()
   where id = o.id;
  update new_manufacturer_order_fulfillments set visible_to_manufacturer = true, updated_at = now() where order_id = o.id;
  insert into new_order_status_history(order_id, from_status, to_status, actor_role, notes, metadata)
  values (o.id, o.status, o.status, 'payment_gateway', 'Payment captured via Razorpay',
          jsonb_build_object('razorpayPaymentId', p_razorpay_payment_id, 'source', p_source));
  delete from customer_cart_items c where c.user_id = o.user_id
     and (exists (select 1 from order_items i where i.order_id = o.id and i.combo_id is null and i.product_id = c.product_id and i.size_label = c.size_label)
          or exists (select 1 from order_items i join new_combo_offers co on co.id = i.combo_id
                      where i.order_id = o.id and c.product_id = co.id and c.size_label = co.size_label));
  for f in select * from new_manufacturer_order_fulfillments where order_id = o.id loop
    perform new_notify(f.manufacturer_id, 'manufacturer', 'ORDER_NEW', 'New paid order ' || o.order_number,
      'A prepaid order is waiting for your confirmation.', 'receipt-outline',
      '/manufacturer/newCustomerOrderDetails?orderId=' || o.id || '&fulfillmentId=' || f.id, o.id, 'order_new:' || f.id);
  end loop;
  perform new_notify(o.user_id, 'customer', 'PAYMENT_CAPTURED', 'Payment received for ' || o.order_number,
    '₹' || o.total || ' paid via Razorpay (' || p_razorpay_payment_id || '). Expected: ' || o.expected_date || '.',
    'card-outline', '/customer/order/' || o.id, o.id, 'payment_captured:' || o.id);
  return jsonb_build_object('ok', true, 'orderId', o.id, 'paymentStatus', 'PAID', 'alreadyProcessed', false);
end;
$$;

-- Non-final provider states: AUTHORIZED / FAILED
create or replace function public.new_mark_payment_state(p_razorpay_order_id text, p_state text, p_razorpay_payment_id text,
  p_error_code text, p_error_description text, p_method text, p_source text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o customer_orders%rowtype;
  p new_payments%rowtype;
begin
  if p_state not in ('AUTHORIZED','FAILED') then raise exception 'Unsupported state' using errcode = '22023'; end if;
  select * into o from customer_orders where razorpay_order_id = p_razorpay_order_id for update;
  if not found then raise exception 'Unknown Razorpay order' using errcode = 'P0002'; end if;
  select * into p from new_payments where razorpay_order_id = p_razorpay_order_id for update;
  insert into new_payment_events(payment_id, order_id, source, event, detail)
  values (p.id, o.id, p_source, 'PAYMENT_' || p_state, jsonb_strip_nulls(jsonb_build_object('razorpayPaymentId', p_razorpay_payment_id,
    'errorCode', p_error_code, 'errorDescription', p_error_description, 'method', p_method)));
  if p.status in ('CAPTURED','REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED') then
    return jsonb_build_object('ok', true, 'orderId', o.id, 'paymentStatus', o.payment_status, 'ignored', true);
  end if;
  update new_payments set status = p_state, method = coalesce(p_method, method),
    error_code = case when p_state = 'FAILED' then p_error_code end,
    error_description = case when p_state = 'FAILED' then p_error_description end, updated_at = now()
   where id = p.id;
  if o.payment_status not in ('PAID','REFUND_PENDING','PARTIALLY_REFUNDED','REFUNDED','CANCELLED') then
    update customer_orders set payment_status = p_state, updated_at = now() where id = o.id;
  end if;
  if p_state = 'FAILED' then
    perform new_notify(o.user_id, 'customer', 'PAYMENT_FAILED', 'Payment failed for ' || o.order_number,
      coalesce(p_error_description, 'The payment did not go through.') || ' You can retry from checkout before the order expires.',
      'alert-circle-outline', '/customer/order/' || o.id, o.id, 'payment_failed:' || coalesce(p_razorpay_payment_id, o.id));
  end if;
  return jsonb_build_object('ok', true, 'orderId', o.id, 'paymentStatus', p_state);
end;
$$;

-- Unpaid online orders release stock + slot after their payment window.
create or replace function public.new_expire_unpaid_orders()
returns integer language plpgsql security definer set search_path = public as $$
declare o record; n integer := 0;
begin
  for o in select * from customer_orders
            where awaiting_payment and payment_expires_at < now() and payment_status in ('PENDING','FAILED','CANCELLED')
            for update skip locked loop
    update new_manufacturer_order_fulfillments set fulfillment_status = 'CANCELLED', cancelled_at = now(), updated_at = now()
     where order_id = o.id and fulfillment_status = 'NEW_ORDER';
    update order_items set item_status = 'CANCELLED' where order_id = o.id;
    perform new_release_order_stock(o.id, null);
    update customer_orders set awaiting_payment = false, cancel_reason = 'Online payment was not completed in time',
      cancelled_by = 'system', payment_status = case when payment_status = 'FAILED' then 'FAILED' else 'CANCELLED' end,
      updated_at = now() where id = o.id;
    perform new_rollup_order(o.id);
    update new_payments set status = 'CANCELLED', updated_at = now() where order_id = o.id and status = 'CREATED';
    insert into new_order_status_history(order_id, from_status, to_status, actor_role, notes)
    values (o.id, 'NEW_ORDER', 'CANCELLED', 'system', 'Online payment was not completed within 30 minutes');
    insert into new_payment_events(order_id, source, event) values (o.id, 'expiry', 'ORDER_EXPIRED_UNPAID');
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- Refund processing claim (prevents two workers calling the provider for the same refund)
create or replace function public.new_claim_refund(p_refund_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r new_refunds%rowtype; p new_payments%rowtype;
begin
  update new_refunds set status = 'PROCESSING', updated_at = now()
   where id = p_refund_id and (status = 'PENDING' or (status = 'PROCESSING' and updated_at < now() - interval '10 minutes'))
  returning * into r;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_claimable'); end if;
  select * into p from new_payments where id = r.payment_id;
  return jsonb_build_object('ok', true, 'refundId', r.id, 'orderId', r.order_id, 'amountPaise', r.amount_paise,
    'razorpayPaymentId', p.razorpay_payment_id, 'reason', r.reason);
end;
$$;

create or replace function public.new_record_refund_result(p_refund_id uuid, p_status text, p_razorpay_refund_id text, p_failure text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r new_refunds%rowtype; p new_payments%rowtype; o customer_orders%rowtype; v_total_refunded integer;
begin
  if p_status not in ('PROCESSED','FAILED','PROCESSING') then raise exception 'Bad status' using errcode = '22023'; end if;
  select * into r from new_refunds where id = p_refund_id for update;
  if not found then raise exception 'Refund not found' using errcode = 'P0002'; end if;
  if r.status = 'PROCESSED' then return jsonb_build_object('ok', true, 'alreadyProcessed', true); end if;
  if p_status = 'PROCESSED' and nullif(p_razorpay_refund_id, '') is null then
    raise exception 'A provider refund id is required' using errcode = '22023';
  end if;
  update new_refunds set status = p_status, razorpay_refund_id = coalesce(p_razorpay_refund_id, razorpay_refund_id),
    failure_reason = case when p_status = 'FAILED' then p_failure end,
    processed_at = case when p_status = 'PROCESSED' then now() end, updated_at = now()
   where id = r.id;
  select * into p from new_payments where id = r.payment_id for update;
  select * into o from customer_orders where id = r.order_id for update;
  insert into new_payment_events(payment_id, order_id, source, event, detail)
  values (p.id, o.id, 'refund', 'REFUND_' || p_status, jsonb_strip_nulls(jsonb_build_object('refundId', r.id,
    'razorpayRefundId', p_razorpay_refund_id, 'failure', p_failure, 'amountPaise', r.amount_paise)));
  if p_status = 'PROCESSED' then
    select coalesce(sum(amount_paise), 0) into v_total_refunded from new_refunds where payment_id = p.id and status = 'PROCESSED';
    update new_payments set refunded_paise = v_total_refunded,
      status = case when v_total_refunded >= amount_paise then 'REFUNDED' else 'PARTIALLY_REFUNDED' end, updated_at = now()
     where id = p.id;
    update customer_orders set payment_status = case
        when v_total_refunded >= p.amount_paise then 'REFUNDED'
        when exists (select 1 from new_refunds where payment_id = p.id and status in ('PENDING','PROCESSING')) then 'REFUND_PENDING'
        else 'PARTIALLY_REFUNDED' end, updated_at = now()
     where id = o.id;
    perform new_notify(o.user_id, 'customer', 'REFUND_PROCESSED', 'Refund processed for ' || o.order_number,
      '₹' || round(r.amount_paise / 100.0, 2) || ' refunded by Razorpay (ref ' || p_razorpay_refund_id || '). Banks may take 5–7 working days to credit it.',
      'cash-outline', '/customer/order/' || o.id, o.id, 'refund_processed:' || r.id);
  elsif p_status = 'FAILED' then
    perform new_notify(o.user_id, 'customer', 'REFUND_FAILED', 'Refund delayed for ' || o.order_number,
      'The payment provider did not accept the refund yet. Our team will retry; no action is needed from you.',
      'alert-circle-outline', '/customer/order/' || o.id, o.id, 'refund_failed:' || r.id);
  end if;
  return jsonb_build_object('ok', true, 'refundId', r.id, 'status', p_status);
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array[
    'new_release_order_stock(text, uuid)', 'new_finalize_order_stock(text, uuid)', 'new_release_order_slot(text)',
    'new_request_refund(text, integer, text, text, uuid, text)', 'new_rollup_order(text)',
    'new_attach_razorpay_order(text, text, integer)', 'new_mark_order_paid(text, text, integer, text, text, boolean)',
    'new_mark_payment_state(text, text, text, text, text, text, text)', 'new_expire_unpaid_orders()',
    'new_claim_refund(uuid)', 'new_record_refund_result(uuid, text, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
  foreach fn in array array[
    'new_place_order(jsonb)', 'new_customer_cancel_order(text, text)',
    'new_update_fulfillment_status(uuid, text, jsonb)', 'new_assign_order_batches(uuid, jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated, service_role', fn);
  end loop;
end $$;
