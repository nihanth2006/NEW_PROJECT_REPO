-- PicklePro supplier module, migration 05 (additive, non-destructive).
-- 1. Server-side validation of godown photo paths (previously only checked in the app).
-- 2. Dispatching a shipment that is linked to a supplier ingredient listing deducts the shipped kilograms from the
--    listing's available stock (moved to sold), under a row lock, and refuses to dispatch more than is available.
--    The existing new_supplier_ingredient_log trigger writes the stock ledger row (change_type SOLD).

-- 1. Godown photo guard ------------------------------------------------------------------------------------------
create or replace function public.new_godown_photo_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_elem jsonb; v_path text;
begin
  if new.photo_paths is null then new.photo_paths := '[]'::jsonb; end if;
  if jsonb_typeof(new.photo_paths) <> 'array' then
    raise exception 'Godown photos must be a list of uploaded files.' using errcode = '22023';
  end if;
  if jsonb_array_length(new.photo_paths) > 6 then
    raise exception 'Up to 6 godown photos are allowed.' using errcode = '22023';
  end if;
  for v_elem in select * from jsonb_array_elements(new.photo_paths) loop
    if jsonb_typeof(v_elem) <> 'string' then
      raise exception 'Godown photos must be a list of uploaded files.' using errcode = '22023';
    end if;
    v_path := v_elem #>> '{}';
    if v_path not like new.supplier_user_id::text || '/product-photos/%' or position('..' in v_path) > 0 or length(v_path) > 300 then
      raise exception 'Godown photos must be uploaded from the godown owner''s account.' using errcode = '42501';
    end if;
  end loop;
  return new;
end; $$;

revoke all on function public.new_godown_photo_guard() from public, anon, authenticated;

drop trigger if exists new_godown_photo_guard on public.new_supplier_godowns;
create trigger new_godown_photo_guard
  before insert or update of photo_paths, supplier_user_id on public.new_supplier_godowns
  for each row execute function public.new_godown_photo_guard();

-- 2. Dispatch deducts linked listing stock ------------------------------------------------------------------------
create or replace function public.new_ship_advance(p_shipment_id uuid, p_to_stage text, p_details jsonb default '{}'::jsonb)
 returns public.new_shipments
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  sh public.new_shipments%rowtype; p public.new_purchase_orders%rowtype; v_uid uuid := auth.uid(); v_prev text;
  v_from int; v_to int; d jsonb := coalesce(p_details, '{}'::jsonb);
  v_tr text; v_veh text; v_trk text; v_proof text;
  l public.new_supplier_ingredients%rowtype;
begin
  select * into sh from public.new_shipments where id = p_shipment_id for update;
  if not found or sh.supplier_user_id <> v_uid then raise exception 'Shipment not found.' using errcode = '42501'; end if;
  if not public.is_approved_supplier() then raise exception 'Supplier is not approved.' using errcode = '42501'; end if;
  if sh.stage in ('DELIVERED','CANCELLED') then raise exception 'Shipment is already %.', lower(sh.stage); end if;

  v_prev := public.new_mfg_begin_internal();
  select * into p from public.new_purchase_orders where id = sh.purchase_order_id for update;

  if p_to_stage = 'CANCELLED' then
    if public.new_ship_stage_order(sh.stage) >= 4 then raise exception 'A dispatched shipment cannot be cancelled.'; end if;
    update public.new_shipments set stage = 'CANCELLED', delivery_remarks = left(coalesce(d->>'remarks', ''), 300)
     where id = sh.id returning * into sh;
    insert into public.new_shipment_stage_history (shipment_id, from_stage, to_stage, actor_user_id, note)
    values (sh.id, 'PREPARING', 'CANCELLED', v_uid, left(coalesce(d->>'remarks', ''), 300));
    perform public.new_supplier_audit(v_uid, 'SHIPMENT_CANCELLED', null, sh.shipment_ref, coalesce(d->>'remarks', ''));
    perform public.new_mfg_end_internal(v_prev);
    return sh;
  end if;

  v_from := public.new_ship_stage_order(sh.stage);
  v_to := public.new_ship_stage_order(p_to_stage);
  if v_to is null then raise exception 'Unknown delivery stage: %', p_to_stage; end if;
  if v_to <> v_from + 1 then
    raise exception 'Invalid transition: % to %. Stages must follow the sequence.', sh.stage, p_to_stage;
  end if;

  v_tr := nullif(btrim(coalesce(d->>'transporter_name', sh.transporter_name)), '');
  v_veh := nullif(btrim(coalesce(d->>'vehicle_number', sh.vehicle_number)), '');
  v_trk := nullif(btrim(coalesce(d->>'tracking_reference', sh.tracking_reference)), '');
  v_proof := nullif(btrim(coalesce(d->>'proof_path', '')), '');

  if p_to_stage = 'DISPATCHED' then
    if v_tr is null then raise exception 'Transporter name is required to dispatch.'; end if;
    if v_trk is null and v_veh is null then raise exception 'A tracking reference or vehicle number is required to dispatch.'; end if;
    if p.status not in ('CONFIRMED','PARTIALLY_RECEIVED','DISPATCHED') then
      raise exception 'The purchase order is % and cannot be dispatched.', p.status;
    end if;
    -- Listing stock is tracked in kilograms; shipments in other units are not converted (no invented conversion).
    if sh.ingredient_id is not null and lower(btrim(coalesce(sh.unit, ''))) in ('kg','kgs','kilogram','kilograms') then
      select * into l from public.new_supplier_ingredients where id = sh.ingredient_id and supplier_user_id = v_uid for update;
      if found then
        if l.available_quantity_kg < sh.quantity then
          raise exception 'Insufficient listing stock to dispatch: % kg available, % kg in this shipment.', l.available_quantity_kg, sh.quantity
            using errcode = '23514';
        end if;
        perform set_config('app.new_stock_change_type', 'SOLD', true);
        perform set_config('app.new_stock_note', left('Dispatched ' || sh.shipment_ref || ' for ' || p.po_number, 300), true);
        update public.new_supplier_ingredients
           set available_quantity_kg = available_quantity_kg - sh.quantity,
               sold_quantity_kg = sold_quantity_kg + sh.quantity
         where id = l.id;
        perform set_config('app.new_stock_change_type', '', true);
        perform set_config('app.new_stock_note', '', true);
      end if;
    end if;
    if p.status in ('CONFIRMED','PARTIALLY_RECEIVED') then
      perform public.new_po_update_status(p.id, 'DISPATCHED', 'Shipment ' || sh.shipment_ref, coalesce(v_trk, v_veh));
    end if;
  end if;
  if p_to_stage = 'DELIVERED' and v_proof is null and sh.proof_of_delivery_path is null then
    raise exception 'Proof of delivery is required to mark a shipment delivered.';
  end if;

  update public.new_shipments set
    stage = p_to_stage,
    transporter_name = coalesce(v_tr, ''), vehicle_number = coalesce(v_veh, ''), tracking_reference = coalesce(v_trk, ''),
    dispatch_date = case when p_to_stage = 'DISPATCHED' then coalesce(nullif(d->>'dispatch_date', '')::date, current_date) else dispatch_date end,
    expected_arrival = coalesce(nullif(d->>'expected_arrival', '')::date, expected_arrival),
    packaging_details = left(coalesce(d->>'packaging_details', packaging_details), 500),
    prepared_quantity = coalesce(nullif(d->>'prepared_quantity', '')::numeric, prepared_quantity),
    preparation_photo_paths = case when d ? 'photo_paths' then d->'photo_paths' else preparation_photo_paths end,
    proof_of_dispatch_path = case when p_to_stage = 'DISPATCHED' and v_proof is not null then v_proof else proof_of_dispatch_path end,
    proof_of_delivery_path = case when p_to_stage = 'DELIVERED' and v_proof is not null then v_proof else proof_of_delivery_path end,
    delivery_remarks = left(coalesce(d->>'remarks', delivery_remarks), 300),
    dispatched_at = case when p_to_stage = 'DISPATCHED' then now() else dispatched_at end,
    delivered_at = case when p_to_stage = 'DELIVERED' then now() else delivered_at end
  where id = sh.id returning * into sh;

  if sh.prepared_quantity is not null and sh.prepared_quantity > sh.quantity then
    raise exception 'Prepared quantity cannot exceed the shipment quantity.';
  end if;

  insert into public.new_shipment_stage_history (shipment_id, from_stage, to_stage, actor_user_id, note)
  values (sh.id, case v_from when 0 then 'PREPARING' else (select s from unnest(array['PREPARING','ORDER_PREPARED','PACKAGING_COMPLETED','READY_FOR_DISPATCH','DISPATCHED','IN_TRANSIT','REACHED_DESTINATION','DELIVERED']) with ordinality t(s, o) where o = v_from + 1) end,
          p_to_stage, v_uid, left(coalesce(d->>'remarks', ''), 300));
  perform public.new_notify(sh.manufacturer_user_id, 'manufacturer', 'SHIPMENT',
    'Shipment ' || sh.shipment_ref || ': ' || replace(initcap(lower(p_to_stage)), '_', ' '),
    sh.material_name || ' · ' || sh.quantity || ' ' || sh.unit
      || case when p_to_stage = 'DELIVERED' then ' — please inspect and record the received quantity.' else '' end,
    'car-outline', '/manufacturer/newMaterialReceiving', null, 'ship:' || sh.id || ':' || p_to_stage);
  perform public.new_supplier_audit(v_uid, 'SHIPMENT_' || p_to_stage, null, sh.shipment_ref, p.po_number);
  perform public.new_mfg_end_internal(v_prev);
  return sh;
end; $function$;
