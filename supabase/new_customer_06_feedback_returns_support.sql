-- PicklePro Customer Module — Migration 06: taste feedback (Taste Complaint Detective), restock alerts,
-- returns & refunds, complaints, support tickets, language preference. Additive only.

-- ---------------------------------------------------------------------------
-- Language preference (persisted per customer)
-- ---------------------------------------------------------------------------
alter table public.customer_profiles add column if not exists preferred_language text not null default 'en';
do $$ begin
  alter table public.customer_profiles add constraint customer_profiles_preferred_language_check
    check (preferred_language in ('en','hi','mr','gu','ta','te'));
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- TASTE FEEDBACK
-- Customer-authored rows are immutable after submit. Investigation lives in a separate table that
-- the responsible manufacturer can work on. Manufacturers never read customer identity.
-- ---------------------------------------------------------------------------
create table if not exists public.new_taste_feedback (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references auth.users(id),
  order_id text not null references public.customer_orders(id),
  fulfillment_id uuid not null references public.new_manufacturer_order_fulfillments(id),
  manufacturer_id uuid not null,
  product_id text not null references public.customer_products(id),
  product_name text not null,
  batch_ref text,
  spice_feedback text not null check (spice_feedback in ('Too mild','Slightly mild','Just right','Too spicy','Extremely spicy')),
  sourness_feedback text not null check (sourness_feedback in ('Not sour enough','Slightly sour','Just right','Too sour','Extremely sour')),
  saltiness_feedback text not null check (saltiness_feedback in ('Not salty enough','Slightly low','Just right','Too salty','Extremely salty')),
  oil_feedback text not null check (oil_feedback in ('Too little oil','Slightly less oil','Just right','Too much oil')),
  sweetness_feedback text not null default 'Balanced' check (sweetness_feedback in ('Not sweet enough','Slightly sweet','Balanced','Too sweet')),
  additional_issues text[] not null default '{}',
  overall_rating integer not null check (overall_rating between 1 and 5),
  would_buy_again text not null check (would_buy_again in ('Yes','Maybe','No')),
  written_comment text check (written_comment is null or length(written_comment) <= 1000),
  photo_path text,
  categories jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique (customer_id, order_id, product_id),
  check (additional_issues <@ array['Bitter taste','Unusual taste','Unusual smell','Unpleasant mango texture',
    'Hard mango pieces','Too much chilli flavour','Too much salt flavour','Other']::text[])
);
create index if not exists new_taste_fb_mfg_idx on public.new_taste_feedback(manufacturer_id, created_at desc);

create table if not exists public.new_taste_feedback_investigations (
  feedback_id uuid primary key references public.new_taste_feedback(id),
  manufacturer_id uuid not null,
  investigation_status text not null default 'New' check (investigation_status in ('New','Under Review',
    'Investigation in Progress','Action Required','Investigation Completed','Closed')),
  assigned_owner text,
  findings text,
  possible_causes text[] not null default '{}',
  corrective_actions text[] not null default '{}',
  internal_notes jsonb not null default '[]'::jsonb,
  completed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.new_taste_feedback enable row level security;
alter table public.new_taste_feedback_investigations enable row level security;
revoke all on public.new_taste_feedback, public.new_taste_feedback_investigations from anon, authenticated;
grant select on public.new_taste_feedback to authenticated;
drop policy if exists taste_fb_customer_read on public.new_taste_feedback;
create policy taste_fb_customer_read on public.new_taste_feedback for select to authenticated
  using (customer_id = auth.uid() or public.is_admin());
-- (manufacturers read through new_manufacturer_taste_feedback(), which strips identity)

-- Deterministic classification (mirrors the app's existing client-side rules, now authoritative)
create or replace function public.new_classify_taste_feedback(f public.new_taste_feedback)
returns jsonb language plpgsql immutable as $$
declare
  c jsonb := '[]'::jsonb;
  i text;
  cat text;
  cmt text := lower(coalesce(f.written_comment, ''));
begin
  if f.spice_feedback <> 'Just right' then c := c || jsonb_build_array(jsonb_build_object('category','Spice Level','subcategory',f.spice_feedback,'confidence',0.95)); end if;
  if f.sourness_feedback <> 'Just right' then c := c || jsonb_build_array(jsonb_build_object('category','Sourness','subcategory',f.sourness_feedback,'confidence',0.95)); end if;
  if f.saltiness_feedback <> 'Just right' then c := c || jsonb_build_array(jsonb_build_object('category','Saltiness','subcategory',f.saltiness_feedback,'confidence',0.95)); end if;
  if f.oil_feedback <> 'Just right' then c := c || jsonb_build_array(jsonb_build_object('category','Oil Level','subcategory',f.oil_feedback,'confidence',0.92)); end if;
  if f.sweetness_feedback <> 'Balanced' then c := c || jsonb_build_array(jsonb_build_object('category','Sweetness','subcategory',f.sweetness_feedback,'confidence',0.90)); end if;
  foreach i in array f.additional_issues loop
    cat := case
      when i = 'Bitter taste' then 'Bitterness'
      when i in ('Unusual smell','Unusual taste') then 'Aroma and Smell'
      when i in ('Unpleasant mango texture','Hard mango pieces') then 'Texture'
      when i = 'Too much chilli flavour' then 'Spice Level'
      when i = 'Too much salt flavour' then 'Saltiness'
      else 'Other Taste Issues' end;
    c := c || jsonb_build_array(jsonb_build_object('category',cat,'subcategory',i,'confidence',0.90));
  end loop;
  if cmt <> '' then
    if (cmt like '%smell%' or cmt like '%aroma%' or cmt like '%odour%') and not c @> '[{"category":"Aroma and Smell"}]' then
      c := c || '[{"category":"Aroma and Smell","subcategory":"Comment analysis: Aroma / Smell concern","confidence":0.85}]'::jsonb; end if;
    if (cmt like '%bitter%' or cmt like '%kauda%') and not c @> '[{"category":"Bitterness"}]' then
      c := c || '[{"category":"Bitterness","subcategory":"Comment analysis: Bitterness reported","confidence":0.88}]'::jsonb; end if;
    if (cmt like '%hard%' or cmt like '%tough%' or cmt like '%mushy%' or cmt like '%texture%') and not c @> '[{"category":"Texture"}]' then
      c := c || '[{"category":"Texture","subcategory":"Comment analysis: Texture concern","confidence":0.86}]'::jsonb; end if;
  end if;
  if jsonb_array_length(c) = 0 and f.overall_rating <= 3 then
    c := '[{"category":"Other Taste Issues","subcategory":"General taste dissatisfaction","confidence":0.80}]'::jsonb;
  end if;
  return c;
end;
$$;

-- payload: { orderId, productId, spiceFeedback, sournessFeedback, saltinessFeedback, oilFeedback, sweetnessFeedback?,
--            additionalIssues?, overallRating, wouldBuyAgain, writtenComment?, photoPath? }
create or replace function public.new_submit_taste_feedback(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_item record;
  v_row new_taste_feedback%rowtype;
  v_photo text := nullif(btrim(coalesce(p_payload->>'photoPath', '')), '');
begin
  if v_uid is null then raise exception 'Please sign in to share taste feedback.' using errcode = '28000'; end if;
  select i.product_id, i.product_name, i.batch_number, f.id as fulfillment_id, f.manufacturer_id, f.fulfillment_status
    into v_item
    from customer_orders o
    join order_items i on i.order_id = o.id
    join new_manufacturer_order_fulfillments f on f.id = i.fulfillment_id
   where o.id = p_payload->>'orderId' and o.user_id = v_uid and i.product_id = p_payload->>'productId'
   order by (f.fulfillment_status = 'DELIVERED') desc
   limit 1;
  if not found then raise exception 'This product is not part of one of your orders.' using errcode = '42501'; end if;
  if v_item.fulfillment_status <> 'DELIVERED' then
    raise exception 'Taste feedback opens once this product has been delivered.' using errcode = 'P0001';
  end if;
  if exists (select 1 from new_taste_feedback where customer_id = v_uid and order_id = p_payload->>'orderId'
              and product_id = p_payload->>'productId') then
    raise exception 'You have already shared taste feedback for this product in this order.' using errcode = '23505';
  end if;
  if v_photo is not null and v_photo not like v_uid::text || '/%' then
    raise exception 'Invalid photo reference.' using errcode = '42501';
  end if;

  insert into new_taste_feedback(customer_id, order_id, fulfillment_id, manufacturer_id, product_id, product_name, batch_ref,
    spice_feedback, sourness_feedback, saltiness_feedback, oil_feedback, sweetness_feedback, additional_issues,
    overall_rating, would_buy_again, written_comment, photo_path)
  values (v_uid, p_payload->>'orderId', v_item.fulfillment_id, v_item.manufacturer_id, v_item.product_id, v_item.product_name,
    v_item.batch_number, p_payload->>'spiceFeedback', p_payload->>'sournessFeedback', p_payload->>'saltinessFeedback',
    p_payload->>'oilFeedback', coalesce(nullif(p_payload->>'sweetnessFeedback', ''), 'Balanced'),
    coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p_payload->'additionalIssues', '[]'::jsonb)) x), '{}'),
    (p_payload->>'overallRating')::int, p_payload->>'wouldBuyAgain', nullif(btrim(coalesce(p_payload->>'writtenComment', '')), ''),
    v_photo)
  returning * into v_row;
  update new_taste_feedback set categories = new_classify_taste_feedback(v_row) where id = v_row.id returning * into v_row;
  insert into new_taste_feedback_investigations(feedback_id, manufacturer_id) values (v_row.id, v_row.manufacturer_id);

  perform new_notify(v_row.manufacturer_id, 'manufacturer', 'TASTE_FEEDBACK', 'New taste feedback: ' || v_row.product_name,
    'Rated ' || v_row.overall_rating || '/5. Open Customer Taste Feedback to review the classification.',
    'restaurant-outline', '/manufacturer/taste-complaint-classification', null, 'taste_fb:' || v_row.id);
  perform new_notify(v_uid, 'customer', 'TASTE_FEEDBACK', 'Thanks for your taste feedback',
    'Your feedback on ' || v_row.product_name || ' was shared with the manufacturer.', 'restaurant-outline',
    '/customer/taste-feedback', v_row.order_id, 'taste_fb_ack:' || v_row.id);

  return jsonb_build_object('ok', true, 'id', v_row.id, 'categories', v_row.categories, 'createdAt', v_row.created_at);
end;
$$;

-- Manufacturer view: own product feedback, no customer identity (stable pseudonym only)
create or replace function public.new_manufacturer_taste_feedback()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not (public.is_approved_manufacturer() or public.is_admin()) then
    raise exception 'Approved manufacturers only' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', f.id,
      'customerId', 'anon-' || substr(md5(f.customer_id::text || f.manufacturer_id::text), 1, 10),
      'customerName', 'Customer ' || upper(substr(md5(f.customer_id::text || f.manufacturer_id::text), 1, 4)),
      'orderId', f.order_id, 'productId', f.product_id, 'productName', f.product_name, 'batchRef', f.batch_ref,
      'spiceFeedback', f.spice_feedback, 'sournessFeedback', f.sourness_feedback, 'saltinessFeedback', f.saltiness_feedback,
      'oilFeedback', f.oil_feedback, 'sweetnessFeedback', f.sweetness_feedback, 'additionalIssues', to_jsonb(f.additional_issues),
      'overallRating', f.overall_rating, 'wouldBuyAgain', f.would_buy_again, 'writtenComment', f.written_comment,
      'hasPhoto', f.photo_path is not null, 'categories', f.categories,
      'investigationStatus', coalesce(inv.investigation_status, 'New'), 'assignedOwner', inv.assigned_owner,
      'findings', inv.findings, 'possibleCauses', to_jsonb(coalesce(inv.possible_causes, '{}')),
      'correctiveActions', to_jsonb(coalesce(inv.corrective_actions, '{}')), 'internalNotes', coalesce(inv.internal_notes, '[]'::jsonb),
      'completedAt', to_char(inv.completed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'),
      'createdAt', to_char(f.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')) order by f.created_at desc)
    from new_taste_feedback f left join new_taste_feedback_investigations inv on inv.feedback_id = f.id
   where f.manufacturer_id = v_uid or public.is_admin()), '[]'::jsonb);
end;
$$;

create or replace function public.new_manufacturer_update_taste_investigation(p_feedback_id uuid, p_status text,
  p_assigned_owner text default null, p_findings text default null, p_possible_causes text[] default null,
  p_corrective_actions text[] default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); inv new_taste_feedback_investigations%rowtype;
begin
  select * into inv from new_taste_feedback_investigations where feedback_id = p_feedback_id for update;
  if not found or not ((inv.manufacturer_id = v_uid and public.is_approved_manufacturer()) or public.is_admin()) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update new_taste_feedback_investigations set
    investigation_status = coalesce(p_status, investigation_status),
    assigned_owner = coalesce(p_assigned_owner, assigned_owner),
    findings = coalesce(p_findings, findings),
    possible_causes = coalesce(p_possible_causes, possible_causes),
    corrective_actions = coalesce(p_corrective_actions, corrective_actions),
    internal_notes = case when nullif(btrim(coalesce(p_note, '')), '') is null then internal_notes
      else internal_notes || jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'author',
        coalesce((select company_name from manufacturer_profiles where id = v_uid), 'Manufacturer'),
        'note', btrim(p_note), 'createdAt', to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI'))) end,
    completed_at = case when coalesce(p_status, investigation_status) in ('Investigation Completed','Closed')
      then coalesce(completed_at, now()) else completed_at end,
    updated_at = now()
  where feedback_id = p_feedback_id;
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- RESTOCK ALERTS
-- ---------------------------------------------------------------------------
create table if not exists public.new_customer_stock_notifications (
  id text primary key default ('sub-' || replace(gen_random_uuid()::text, '-', '')),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id text not null references public.customer_products(id) on delete cascade,
  status text not null default 'SUBSCRIBED' check (status in ('SUBSCRIBED','NOTIFIED','UNSUBSCRIBED')),
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, product_id)
);
create index if not exists new_stock_sub_product_idx on public.new_customer_stock_notifications(product_id) where status = 'SUBSCRIBED';

create table if not exists public.new_restock_alert_events (
  id uuid primary key default gen_random_uuid(),
  subscription_id text not null,
  user_id uuid not null,
  product_id text not null,
  availability_event_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (subscription_id, availability_event_at)
);

alter table public.new_customer_stock_notifications enable row level security;
alter table public.new_restock_alert_events enable row level security;
revoke all on public.new_customer_stock_notifications, public.new_restock_alert_events from anon, authenticated;
grant select on public.new_customer_stock_notifications, public.new_restock_alert_events to authenticated;
drop policy if exists stock_sub_own on public.new_customer_stock_notifications;
create policy stock_sub_own on public.new_customer_stock_notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists restock_events_own on public.new_restock_alert_events;
create policy restock_events_own on public.new_restock_alert_events for select to authenticated using (user_id = auth.uid());

create or replace function public.new_stock_subscribe(p_product_id text, p_subscribe boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_row new_customer_stock_notifications%rowtype; v_prev text;
begin
  if v_uid is null then raise exception 'Please sign in to get restock alerts.' using errcode = '28000'; end if;
  if not exists (select 1 from customer_products where id = p_product_id and is_active) then
    raise exception 'Product not found' using errcode = 'P0002';
  end if;
  select status into v_prev from new_customer_stock_notifications where user_id = v_uid and product_id = p_product_id;
  if p_subscribe then
    insert into new_customer_stock_notifications(user_id, product_id, status) values (v_uid, p_product_id, 'SUBSCRIBED')
    on conflict (user_id, product_id) do update set status = 'SUBSCRIBED', updated_at = now()
    returning * into v_row;
  else
    update new_customer_stock_notifications set status = 'UNSUBSCRIBED', updated_at = now()
     where user_id = v_uid and product_id = p_product_id returning * into v_row;
  end if;
  return jsonb_build_object('ok', true, 'alreadySubscribed', coalesce(v_prev = 'SUBSCRIBED' and p_subscribe, false),
    'subscription', case when v_row.id is null then null else jsonb_build_object('id', v_row.id, 'status', v_row.status) end);
end;
$$;

-- Fires only on a real availability change (inventory or manual toggle) from unavailable -> available
create or replace function public.new_trg_restock_alerts()
returns trigger language plpgsql security definer set search_path = public as $$
declare s record;
begin
  if new.is_available and not coalesce(old.is_available, false) then
    for s in select * from new_customer_stock_notifications where product_id = new.id and status = 'SUBSCRIBED' for update loop
      insert into new_restock_alert_events(subscription_id, user_id, product_id, availability_event_at)
      values (s.id, s.user_id, new.id, new.availability_updated_at) on conflict do nothing;
      if found then
        perform new_notify(s.user_id, 'customer', 'RESTOCK', new.name || ' is back in stock',
          'Order now while stock lasts.', 'notifications-outline', '/customer/product/' || new.id, null,
          'restock:' || s.id || ':' || extract(epoch from new.availability_updated_at)::bigint);
        update new_customer_stock_notifications set status = 'NOTIFIED', notified_at = now(), updated_at = now() where id = s.id;
      end if;
    end loop;
  end if;
  return new;
end;
$$;
drop trigger if exists new_restock_alerts on public.customer_products;
create trigger new_restock_alerts after update of is_available on public.customer_products
  for each row execute function public.new_trg_restock_alerts();

-- ---------------------------------------------------------------------------
-- RETURNS & REFUNDS
-- ---------------------------------------------------------------------------
create table if not exists public.customer_returns (
  id text primary key,
  user_id uuid not null references auth.users(id),
  order_id text not null references public.customer_orders(id),
  order_item_id uuid references public.order_items(id),
  fulfillment_id uuid references public.new_manufacturer_order_fulfillments(id),
  manufacturer_id uuid,
  product_id text,
  product_name text not null,
  reason text not null check (length(btrim(reason)) >= 3),
  notes text not null default '' check (length(notes) <= 1000),
  status text not null default 'UNDER REVIEW' check (status in ('UNDER REVIEW','APPROVED','REJECTED','COMPLETED')),
  image text,
  image_path text,
  refund_amount integer,
  refund_id uuid references public.new_refunds(id),
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at_label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists customer_returns_one_open_per_item on public.customer_returns(user_id, order_id, product_name)
  where status <> 'REJECTED';
create sequence if not exists public.new_return_seq start 1001;

alter table public.customer_returns enable row level security;
revoke all on public.customer_returns from anon, authenticated;
grant select on public.customer_returns to authenticated;
drop policy if exists returns_read on public.customer_returns;
create policy returns_read on public.customer_returns for select to authenticated
  using (user_id = auth.uid() or manufacturer_id = auth.uid() or public.is_admin());

-- payload: { orderId, productName, productId?, reason, notes?, imagePath?, imageUrl? }
create or replace function public.new_create_return(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  o customer_orders%rowtype;
  v_item record;
  v_days integer;
  v_id text;
  v_row customer_returns%rowtype;
  v_path text := nullif(btrim(coalesce(p_payload->>'imagePath', '')), '');
begin
  if v_uid is null then raise exception 'Please sign in to submit a return.' using errcode = '28000'; end if;
  select * into o from customer_orders where id = p_payload->>'orderId' and user_id = v_uid;
  if not found then raise exception 'Order not found for your account.' using errcode = '42501'; end if;
  select i.id, i.product_id, i.product_name, i.fulfillment_id, f.manufacturer_id, f.fulfillment_status, f.delivered_at
    into v_item
    from order_items i join new_manufacturer_order_fulfillments f on f.id = i.fulfillment_id
   where i.order_id = o.id
     and (i.product_id = p_payload->>'productId' or lower(i.product_name) = lower(btrim(coalesce(p_payload->>'productName', ''))))
   order by (f.fulfillment_status = 'DELIVERED') desc limit 1;
  if not found then raise exception 'This product is not part of the selected order.' using errcode = '22023'; end if;
  if v_item.fulfillment_status <> 'DELIVERED' then
    raise exception 'Return requests can only be submitted for delivered items.' using errcode = 'P0001';
  end if;
  select return_window_days into v_days from new_checkout_settings where id;
  if v_item.delivered_at < now() - make_interval(days => v_days) then
    raise exception 'The % day return window for this item has closed.', v_days using errcode = 'P0001';
  end if;
  if exists (select 1 from customer_returns where user_id = v_uid and order_id = o.id
              and product_name = v_item.product_name and status <> 'REJECTED') then
    raise exception 'A return request already exists for this item.' using errcode = '23505';
  end if;
  if v_path is not null and v_path not like v_uid::text || '/%' then
    raise exception 'Invalid image reference.' using errcode = '42501';
  end if;
  v_id := 'RET-' || to_char(now() at time zone 'Asia/Kolkata', 'YYYY') || '-' || nextval('new_return_seq');
  insert into customer_returns(id, user_id, order_id, order_item_id, fulfillment_id, manufacturer_id, product_id, product_name,
    reason, notes, status, image, image_path, created_at_label)
  values (v_id, v_uid, o.id, v_item.id, v_item.fulfillment_id, v_item.manufacturer_id, v_item.product_id, v_item.product_name,
    btrim(p_payload->>'reason'), coalesce(btrim(p_payload->>'notes'), ''), 'UNDER REVIEW',
    nullif(p_payload->>'imageUrl', ''), v_path, to_char(now() at time zone 'Asia/Kolkata', 'DD Mon YYYY'))
  returning * into v_row;
  perform new_notify(v_item.manufacturer_id, 'manufacturer', 'RETURN_REQUESTED', 'Return requested: ' || v_item.product_name,
    'Order ' || o.order_number || ' · Reason: ' || v_row.reason, 'return-down-back-outline',
    '/manufacturer/newCustomerOrderDetails?orderId=' || o.id || '&fulfillmentId=' || v_item.fulfillment_id, o.id, 'return_req:' || v_id);
  perform new_notify(v_uid, 'customer', 'RETURN_REQUESTED', 'Return ' || v_id || ' submitted',
    'We will review your request for ' || v_item.product_name || ' and update you here.', 'return-down-back-outline',
    '/customer/returns', o.id, 'return_ack:' || v_id);
  return jsonb_build_object('ok', true, 'returnRequest', jsonb_build_object('id', v_row.id, 'orderId', v_row.order_id,
    'productName', v_row.product_name, 'reason', v_row.reason, 'notes', v_row.notes, 'status', v_row.status,
    'createdAt', v_row.created_at, 'image', v_row.image));
end;
$$;

-- Review by the fulfilling manufacturer or an admin. Approval of a prepaid item requests a real refund.
create or replace function public.new_review_return(p_return_id text, p_decision text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r customer_returns%rowtype;
  o customer_orders%rowtype;
  i order_items%rowtype;
  v_amount integer;
  v_refund uuid;
begin
  select * into r from customer_returns where id = p_return_id for update;
  if not found or not ((r.manufacturer_id = v_uid and public.is_approved_manufacturer()) or public.is_admin()) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if r.status <> 'UNDER REVIEW' then raise exception 'This return has already been reviewed.' using errcode = 'P0001'; end if;
  if p_decision not in ('APPROVED','REJECTED') then raise exception 'Decision must be APPROVED or REJECTED' using errcode = '22023'; end if;
  if p_decision = 'REJECTED' and length(btrim(coalesce(p_note, ''))) < 3 then
    raise exception 'A reason is required to reject a return.' using errcode = '22023';
  end if;
  select * into o from customer_orders where id = r.order_id for update;
  select * into i from order_items where id = r.order_item_id;
  -- item share of what the customer actually paid (after discount, incl. tax)
  v_amount := round(i.item_subtotal::numeric * (o.total - o.delivery_charge) / nullif(o.subtotal, 0));
  if p_decision = 'APPROVED' and o.payment_status in ('PAID','PARTIALLY_REFUNDED','REFUND_PENDING') then
    v_refund := new_request_refund(o.id, v_amount * 100, 'Return ' || r.id || ' approved', 'return:' || r.id, r.fulfillment_id, r.id);
  end if;
  update customer_returns set status = p_decision, review_note = nullif(btrim(coalesce(p_note, '')), ''), reviewed_by = v_uid,
    reviewed_at = now(), refund_amount = case when p_decision = 'APPROVED' then v_amount end, refund_id = v_refund, updated_at = now()
   where id = r.id;
  perform new_notify(r.user_id, 'customer', 'RETURN_' || p_decision, 'Return ' || r.id || ' ' || lower(p_decision),
    case when p_decision = 'REJECTED' then 'Reason: ' || btrim(p_note)
         when v_refund is not null then 'A refund of ₹' || v_amount || ' has been requested from the payment provider. We will confirm once it is processed.'
         else 'Your return was approved. As this was a Cash on Delivery order, our team will contact you to settle the refund.' end,
    'return-down-back-outline', '/customer/returns', r.order_id, 'return_review:' || r.id);
  return jsonb_build_object('ok', true, 'returnId', r.id, 'status', p_decision, 'refundId', v_refund, 'refundAmount', v_amount);
end;
$$;

-- When a return's refund is confirmed by the provider, the return completes.
create or replace function public.new_trg_refund_completes_return()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'PROCESSED' and old.status <> 'PROCESSED' and new.return_id is not null then
    update customer_returns set status = 'COMPLETED', updated_at = now() where id = new.return_id and status = 'APPROVED';
  end if;
  return new;
end;
$$;
drop trigger if exists new_refund_completes_return on public.new_refunds;
create trigger new_refund_completes_return after update of status on public.new_refunds
  for each row execute function public.new_trg_refund_completes_return();

-- ---------------------------------------------------------------------------
-- COMPLAINTS (existing app inserts directly; ids are client text like 'CR-2026-1234')
-- ---------------------------------------------------------------------------
create table if not exists public.customer_complaints (
  row_id uuid primary key default gen_random_uuid(),
  id text not null,
  user_id uuid not null references auth.users(id),
  order_id text,
  product_name text not null default '',
  category text not null check (length(btrim(category)) >= 2),
  batch_ref text,
  description text not null check (length(btrim(description)) between 5 and 2000),
  status text not null default 'UNDER REVIEW' check (status in ('UNDER REVIEW','INFO REQUESTED','RESOLVED')),
  attachment_url text,
  resolution_note text,
  created_at_label text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);

create or replace function public.new_trg_complaint_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare f record;
begin
  if current_user in ('authenticated', 'anon') then
    new.status := 'UNDER REVIEW';
    new.resolution_note := null;
    if new.order_id is not null and new.order_id <> '' and not exists (
        select 1 from customer_orders where id = new.order_id and user_id = auth.uid()) then
      raise exception 'Order not found for your account.' using errcode = '42501';
    end if;
  end if;
  perform new_notify(new.user_id, 'customer', 'COMPLAINT', 'Complaint ' || new.id || ' recorded',
    'Our quality team will review it and reply here.', 'chatbox-ellipses-outline', '/customer/complaints',
    nullif(new.order_id, ''), 'complaint:' || new.row_id);
  for f in select distinct manufacturer_id, id from new_manufacturer_order_fulfillments
            where order_id = new.order_id and visible_to_manufacturer loop
    perform new_notify(f.manufacturer_id, 'manufacturer', 'COMPLAINT', 'Customer complaint on an order',
      new.category || ': ' || left(new.description, 120), 'chatbox-ellipses-outline',
      '/manufacturer/newCustomerOrderDetails?orderId=' || new.order_id || '&fulfillmentId=' || f.id, new.order_id,
      'complaint_mfg:' || new.row_id || ':' || f.id);
  end loop;
  return new;
end;
$$;
drop trigger if exists new_complaint_guard on public.customer_complaints;
create trigger new_complaint_guard before insert on public.customer_complaints
  for each row execute function public.new_trg_complaint_guard();

alter table public.customer_complaints enable row level security;
revoke all on public.customer_complaints from anon, authenticated;
grant select, insert on public.customer_complaints to authenticated;
drop policy if exists complaints_own_read on public.customer_complaints;
create policy complaints_own_read on public.customer_complaints for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists complaints_own_insert on public.customer_complaints;
create policy complaints_own_insert on public.customer_complaints for insert to authenticated
  with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- SUPPORT TICKETS
-- ---------------------------------------------------------------------------
create sequence if not exists public.new_support_ticket_seq start 5001;
create table if not exists public.new_support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_number text not null unique default ('SUP-' || nextval('public.new_support_ticket_seq')),
  user_id uuid not null references auth.users(id),
  category text not null check (category in ('CALLBACK','ORDER','PAYMENT','REFUND','PRODUCT','ACCOUNT','OTHER')),
  subject text not null check (length(btrim(subject)) between 3 and 200),
  message text not null default '' check (length(message) <= 2000),
  order_id text,
  contact_phone text,
  status text not null default 'OPEN' check (status in ('OPEN','IN_PROGRESS','RESOLVED','CLOSED')),
  admin_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists new_support_user_idx on public.new_support_tickets(user_id, created_at desc);

create or replace function public.new_trg_support_ticket_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.status := 'OPEN';
      new.admin_note := null;
      if new.order_id is not null and not exists (select 1 from customer_orders where id = new.order_id and user_id = auth.uid()) then
        raise exception 'Order not found for your account.' using errcode = '42501';
      end if;
      if exists (select 1 from new_support_tickets where user_id = new.user_id and category = 'CALLBACK'
                  and status in ('OPEN','IN_PROGRESS') and new.category = 'CALLBACK') then
        raise exception 'You already have an open callback request.' using errcode = '23505';
      end if;
    elsif not public.is_admin() then
      raise exception 'Only support staff can update tickets.' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'INSERT' then
    perform new_notify(new.user_id, 'customer', 'SUPPORT', 'Support ticket ' || new.ticket_number || ' opened',
      case when new.category = 'CALLBACK' then 'Our team will call you back.' else 'Our team will reply here.' end,
      'headset-outline', '/customer/support', new.order_id, 'support_open:' || new.id);
  elsif new.status is distinct from old.status then
    perform new_notify(new.user_id, 'customer', 'SUPPORT', 'Ticket ' || new.ticket_number || ': ' || initcap(replace(lower(new.status), '_', ' ')),
      coalesce(new.admin_note, 'Your support ticket was updated.'), 'headset-outline', '/customer/support', new.order_id,
      'support_status:' || new.id || ':' || new.status);
  end if;
  new.updated_at := now();
  return new;
end;
$$;
drop trigger if exists new_support_ticket_guard on public.new_support_tickets;
create trigger new_support_ticket_guard before insert or update on public.new_support_tickets
  for each row execute function public.new_trg_support_ticket_guard();

alter table public.new_support_tickets enable row level security;
revoke all on public.new_support_tickets from anon, authenticated;
grant select, insert on public.new_support_tickets to authenticated;
grant update (status, admin_note) on public.new_support_tickets to authenticated;
drop policy if exists support_read on public.new_support_tickets;
create policy support_read on public.new_support_tickets for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists support_insert on public.new_support_tickets;
create policy support_insert on public.new_support_tickets for insert to authenticated with check (user_id = auth.uid());
drop policy if exists support_admin_update on public.new_support_tickets;
create policy support_admin_update on public.new_support_tickets for update to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- Privileges + realtime
-- ---------------------------------------------------------------------------
revoke all on function public.new_classify_taste_feedback(public.new_taste_feedback) from public, anon, authenticated;
revoke all on function public.new_trg_restock_alerts() from public, anon, authenticated;
revoke all on function public.new_trg_refund_completes_return() from public, anon, authenticated;
revoke all on function public.new_trg_complaint_guard() from public, anon, authenticated;
revoke all on function public.new_trg_support_ticket_guard() from public, anon, authenticated;
do $$
declare fn text;
begin
  foreach fn in array array['new_submit_taste_feedback(jsonb)', 'new_manufacturer_taste_feedback()',
    'new_manufacturer_update_taste_investigation(uuid, text, text, text, text[], text[], text)',
    'new_stock_subscribe(text, boolean)', 'new_create_return(jsonb)', 'new_review_return(text, text, text)'] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated, service_role', fn);
  end loop;
end $$;

do $$
declare t text;
begin
  foreach t in array array['customer_returns','customer_complaints','new_support_tickets','new_customer_stock_notifications','new_taste_feedback'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; end;
  end loop;
end $$;
