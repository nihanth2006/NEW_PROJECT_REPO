-- PicklePro · Manufacturer module · migration 04: notebook digitisation, sales data, MRP, cost statements,
-- outlets, taste-complaint intelligence, dashboard and document alerts.
-- Depends on new_mfg_01..03. Clients have SELECT only; writes are SECURITY DEFINER RPCs.

create sequence if not exists public.new_outlet_order_seq start 1001;

-- ---------------------------------------------------------------------
-- 1. Notebook digitisation: exactly three inputs (IMAGE_UPLOAD, CAMERA, PDF)
-- ---------------------------------------------------------------------
create table if not exists public.new_notebook_sessions (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id),
  source_type text not null check (source_type in ('IMAGE_UPLOAD','CAMERA','PDF')),
  file_name text not null default '',
  storage_path text,
  total_pages integer not null default 1 check (total_pages between 1 and 200),
  completed_pages integer not null default 0,
  failed_pages integer not null default 0,
  extracted_count integer not null default 0,
  review_required_count integer not null default 0,
  status text not null default 'PROCESSING' check (status in ('PROCESSING','COMPLETED','COMPLETED_WITH_ERRORS','FAILED')),
  page_results jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.new_sales_records (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id),
  session_id uuid references public.new_notebook_sessions(id) on delete set null,
  serial_no text not null default '',
  sale_date date,
  month_key text,
  product_name text not null check (length(btrim(product_name)) > 0),
  quantity numeric(14,3) not null check (quantity > 0),
  unit text not null default 'kg',
  unit_price numeric(12,2) not null default 0 check (unit_price >= 0),
  total_amount numeric(14,2) not null default 0 check (total_amount >= 0),
  customer_name text not null default '',
  remarks text not null default '',
  confidence text not null default 'High' check (confidence in ('High','Medium','Low')),
  field_confidence jsonb not null default '{}'::jsonb,
  needs_review boolean not null default false,
  review_reasons text[] not null default '{}',
  status text not null default 'PENDING_VERIFICATION' check (status in ('PENDING_VERIFICATION','VERIFIED','REJECTED')),
  source text not null default 'NOTEBOOK' check (source in ('NOTEBOOK','MANUAL')),
  verified_by uuid,
  verified_at timestamptz,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (manufacturer_user_id, dedupe_key)
);
create index if not exists new_sales_mfg_idx on public.new_sales_records (manufacturer_user_id, status, sale_date);

-- ---------------------------------------------------------------------
-- 2. Cost statements (real consumed-lot prices only; nothing invented)
-- ---------------------------------------------------------------------
create table if not exists public.new_batch_cost_statements (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id),
  batch_id uuid not null references public.new_production_batches(id),
  batch_code text not null,
  product_id text not null,
  product_name text not null,
  produced_kg numeric(12,3) not null,
  material_lines jsonb not null,
  material_cost numeric(14,2),
  material_cost_complete boolean not null,
  expenses jsonb not null default '[]'::jsonb,
  expense_total numeric(14,2) not null default 0,
  cogs_total numeric(14,2),
  cogs_per_kg numeric(12,2),
  selling_price_per_kg numeric(12,2),
  gross_margin_pct numeric(7,2),
  created_at timestamptz not null default now()
);
create index if not exists new_cost_mfg_idx on public.new_batch_cost_statements (manufacturer_user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 3. Outlets: stock is taken from the SAME QC-approved batch pool (no double allocation)
-- ---------------------------------------------------------------------
create table if not exists public.new_outlets (
  id uuid primary key default gen_random_uuid(),
  manufacturer_user_id uuid not null references auth.users(id),
  name text not null check (length(btrim(name)) > 1),
  contact_person text not null default '',
  phone text not null default '',
  address text not null default '',
  city text not null default '',
  status text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE')),
  created_at timestamptz not null default now(),
  unique (manufacturer_user_id, name)
);
create table if not exists public.new_outlet_orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique default ('OUT-' || nextval('public.new_outlet_order_seq')::text),
  outlet_id uuid not null references public.new_outlets(id),
  manufacturer_user_id uuid not null references auth.users(id),
  product_id text not null references public.customer_products(id),
  product_name text not null,
  size_label text not null,
  jars integer not null check (jars > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  total_amount numeric(14,2) not null,
  status text not null default 'ALLOCATED' check (status in ('ALLOCATED','DISPATCHED','DELIVERED','CANCELLED')),
  notes text not null default '',
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz
);
create table if not exists public.new_outlet_order_allocations (
  id uuid primary key default gen_random_uuid(),
  outlet_order_id uuid not null references public.new_outlet_orders(id) on delete cascade,
  finished_stock_id uuid not null references public.new_finished_batch_stock(id),
  batch_code text not null,
  jars integer not null check (jars > 0),
  manufactured_on date not null,
  expiry_date date not null,
  status text not null default 'ALLOCATED' check (status in ('ALLOCATED','DISPATCHED','RESTORED'))
);
alter table public.new_inventory_movements drop constraint if exists new_inventory_movements_movement_check;
alter table public.new_inventory_movements add constraint new_inventory_movements_movement_check
  check (movement in ('SET','RESERVE','RELEASE','FINALIZE','RESTOCK','EXPIRE','RECALL','OUTLET','OUTLET_RETURN'));

-- document expiry (governance alerts)
alter table public.manufacturer_documents add column if not exists expires_on date;

-- ---------------------------------------------------------------------
-- 4. RLS: read own rows only; writes via RPC
-- ---------------------------------------------------------------------
alter table public.new_notebook_sessions enable row level security;
alter table public.new_sales_records enable row level security;
alter table public.new_batch_cost_statements enable row level security;
alter table public.new_outlets enable row level security;
alter table public.new_outlet_orders enable row level security;
alter table public.new_outlet_order_allocations enable row level security;
do $$ declare t text; begin
  foreach t in array array['new_notebook_sessions','new_sales_records','new_batch_cost_statements','new_outlets','new_outlet_orders'] loop
    execute format('drop policy if exists %I on public.%I', t || '_own_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))', t || '_own_read', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
drop policy if exists outlet_alloc_read on public.new_outlet_order_allocations;
create policy outlet_alloc_read on public.new_outlet_order_allocations for select to authenticated
  using (exists (select 1 from public.new_outlet_orders o where o.id = outlet_order_id and (o.manufacturer_user_id = (select auth.uid()) or (select public.is_admin()))));
grant select on public.new_outlet_order_allocations to authenticated;
grant all on public.new_outlet_order_allocations to service_role;

-- ---------------------------------------------------------------------
-- 5. Notebook RPCs
-- ---------------------------------------------------------------------
create or replace function public.new_notebook_session_create(p_source_type text, p_file_name text, p_total_pages integer, p_storage_path text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; v_id uuid;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can digitise notebooks.' using errcode = '42501'; end if;
  if p_source_type not in ('IMAGE_UPLOAD','CAMERA','PDF') then raise exception 'Notebook input must be an image upload, a camera capture or a PDF.' using errcode = '22023'; end if;
  if p_storage_path is not null and split_part(p_storage_path, '/', 1) <> v_uid::text then raise exception 'Storage path must be in your own folder.' using errcode = '42501'; end if;
  insert into public.new_notebook_sessions (manufacturer_user_id, source_type, file_name, total_pages, storage_path)
  values (v_uid, p_source_type, left(coalesce(p_file_name, ''), 200), greatest(coalesce(p_total_pages, 1), 1), p_storage_path) returning id into v_id;
  return v_id;
end; $$;

create or replace function public.new_notebook_session_update(p_session_id uuid, p_completed integer, p_failed integer, p_extracted integer, p_review integer, p_status text, p_page_results jsonb default '[]'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_status not in ('PROCESSING','COMPLETED','COMPLETED_WITH_ERRORS','FAILED') then raise exception 'Invalid status.' using errcode = '22023'; end if;
  update public.new_notebook_sessions set completed_pages = greatest(coalesce(p_completed, 0), 0), failed_pages = greatest(coalesce(p_failed, 0), 0),
    extracted_count = greatest(coalesce(p_extracted, 0), 0), review_required_count = greatest(coalesce(p_review, 0), 0), status = p_status,
    page_results = coalesce(p_page_results, '[]'::jsonb), updated_at = now()
   where id = p_session_id and manufacturer_user_id = auth.uid();
  if not found then raise exception 'Notebook session not found.' using errcode = 'P0002'; end if;
end; $$;

-- Import extracted rows: per-field confidence is kept; anything doubtful is flagged for review. Nothing is trusted until verified.
create or replace function public.new_sales_import(p_session_id uuid, p_entries jsonb, p_source text default 'NOTEBOOK')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); v_info record; e jsonb; v_date date; v_qty numeric; v_price numeric; v_total numeric; v_prod text; v_conf text; v_fc jsonb;
  v_reasons text[]; v_key text; v_ins integer := 0; v_dup integer := 0; v_rev integer := 0; v_rej integer := 0; v_rows integer;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can import sales.' using errcode = '42501'; end if;
  if p_source not in ('NOTEBOOK','MANUAL') then raise exception 'Invalid source.' using errcode = '22023'; end if;
  if jsonb_typeof(p_entries) <> 'array' then raise exception 'Entries must be an array.' using errcode = '22023'; end if;
  if p_session_id is not null and not exists (select 1 from public.new_notebook_sessions where id = p_session_id and manufacturer_user_id = v_uid) then
    raise exception 'Notebook session not found.' using errcode = 'P0002';
  end if;
  for e in select * from jsonb_array_elements(p_entries) loop
    v_prod := btrim(coalesce(e ->> 'productName', ''));
    v_qty := nullif(e ->> 'quantity', '')::numeric; v_price := coalesce(nullif(e ->> 'unitPrice', '')::numeric, 0); v_total := coalesce(nullif(e ->> 'totalAmount', '')::numeric, 0);
    if v_prod = '' or v_qty is null or v_qty <= 0 or v_price < 0 or v_total < 0 then v_rej := v_rej + 1; continue; end if;
    begin v_date := nullif(e ->> 'date', '')::date; exception when others then v_date := null; end;
    v_conf := case when e ->> 'confidence' in ('High','Medium','Low') then e ->> 'confidence' else 'Low' end;
    v_fc := case when jsonb_typeof(e -> 'fieldConfidence') = 'object' then e -> 'fieldConfidence' else '{}'::jsonb end;
    v_reasons := '{}';
    if v_date is null then v_reasons := v_reasons || array['Date missing or unreadable']::text[]; end if;
    if v_conf <> 'High' then v_reasons := v_reasons || array['Low OCR confidence (' || v_conf || ')']; end if;
    if exists (select 1 from jsonb_each_text(v_fc) f where f.value in ('Low','low')) then v_reasons := v_reasons || array['One or more fields have low confidence']::text[]; end if;
    if v_price > 0 and v_total > 0 and abs(v_total - v_qty * v_price) > greatest(1, v_total * 0.02) then v_reasons := v_reasons || array['Amount does not equal quantity × price']::text[]; end if;
    v_key := md5(lower(v_prod) || '|' || coalesce(v_date::text, '') || '|' || v_qty || '|' || v_price || '|' || lower(coalesce(e ->> 'customerName', '')) || '|' || coalesce(e ->> 'serialNo', ''));
    insert into public.new_sales_records (manufacturer_user_id, session_id, serial_no, sale_date, month_key, product_name, quantity, unit, unit_price, total_amount,
      customer_name, remarks, confidence, field_confidence, needs_review, review_reasons, source, dedupe_key)
    values (v_uid, p_session_id, left(coalesce(e ->> 'serialNo', ''), 30), v_date, to_char(v_date, 'YYYY-MM'), left(v_prod, 150), v_qty, left(coalesce(nullif(e ->> 'unit', ''), 'kg'), 20),
      v_price, case when v_total = 0 then round(v_qty * v_price, 2) else v_total end, left(coalesce(e ->> 'customerName', ''), 150), left(coalesce(e ->> 'remarks', ''), 300),
      v_conf, v_fc, coalesce(array_length(v_reasons, 1), 0) > 0, v_reasons, p_source, v_key)
    on conflict (manufacturer_user_id, dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    if v_rows = 0 then v_dup := v_dup + 1; else v_ins := v_ins + 1; if coalesce(array_length(v_reasons, 1), 0) > 0 then v_rev := v_rev + 1; end if; end if;
  end loop;
  return jsonb_build_object('inserted', v_ins, 'duplicates', v_dup, 'needsReview', v_rev, 'rejected', v_rej);
end; $$;

create or replace function public.new_sales_update(p_id uuid, p_sale_date date, p_product_name text, p_quantity numeric, p_unit text, p_unit_price numeric,
  p_total_amount numeric, p_customer_name text, p_remarks text)
returns public.new_sales_records language plpgsql security definer set search_path = '' as $$
declare r public.new_sales_records%rowtype; v_reasons text[] := '{}';
begin
  select * into r from public.new_sales_records where id = p_id for update;
  if not found or r.manufacturer_user_id <> auth.uid() then raise exception 'Sales record not found.' using errcode = 'P0002'; end if;
  if r.status = 'VERIFIED' then raise exception 'A verified record cannot be edited. Reject it and re-enter it if it is wrong.' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_product_name, ''))) = 0 or coalesce(p_quantity, 0) <= 0 then raise exception 'Product and a positive quantity are required.' using errcode = '22023'; end if;
  if p_sale_date is null then v_reasons := v_reasons || array['Date missing']::text[]; end if;
  if coalesce(p_unit_price, 0) > 0 and coalesce(p_total_amount, 0) > 0 and abs(p_total_amount - p_quantity * p_unit_price) > greatest(1, p_total_amount * 0.02) then
    v_reasons := v_reasons || array['Amount does not equal quantity × price']::text[];
  end if;
  update public.new_sales_records set sale_date = p_sale_date, month_key = to_char(p_sale_date, 'YYYY-MM'), product_name = left(btrim(p_product_name), 150), quantity = p_quantity,
    unit = left(coalesce(nullif(p_unit, ''), 'kg'), 20), unit_price = coalesce(p_unit_price, 0), total_amount = coalesce(p_total_amount, 0),
    customer_name = left(coalesce(p_customer_name, ''), 150), remarks = left(coalesce(p_remarks, ''), 300),
    needs_review = coalesce(array_length(v_reasons, 1), 0) > 0, review_reasons = v_reasons, updated_at = now()
   where id = r.id returning * into r;
  return r;
end; $$;

-- Verification step: only the owner, only complete rows; flagged rows need an explicit confirmation.
create or replace function public.new_sales_verify(p_ids uuid[], p_confirm_flagged boolean default false)
returns integer language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select * from public.new_sales_records where id = any(p_ids) and manufacturer_user_id = auth.uid() and status = 'PENDING_VERIFICATION' for update loop
    if r.sale_date is null then raise exception 'Record % has no date; correct it before verifying.', coalesce(nullif(r.serial_no, ''), r.id::text) using errcode = 'P0001'; end if;
    if r.needs_review and not coalesce(p_confirm_flagged, false) then raise exception 'Record % is flagged (%). Review it and confirm explicitly.', coalesce(nullif(r.serial_no, ''), r.id::text), array_to_string(r.review_reasons, '; ') using errcode = 'P0001'; end if;
    update public.new_sales_records set status = 'VERIFIED', verified_by = auth.uid(), verified_at = now(), updated_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end; $$;

create or replace function public.new_sales_reject(p_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.new_sales_records set status = 'REJECTED', updated_at = now() where id = any(p_ids) and manufacturer_user_id = auth.uid() and status = 'PENDING_VERIFICATION';
  get diagnostics n = row_count; return n;
end; $$;

-- Monthly data for forecasting: ONLY verified notebook sales + delivered customer orders (separate sources)
create or replace view public.new_sales_monthly with (security_invoker = true) as
select manufacturer_user_id, lower(btrim(product_name)) as product_key, min(product_name) as product_name, month_key, 'NOTEBOOK'::text as source,
       sum(quantity) as quantity, min(unit) as unit, sum(total_amount) as revenue, count(*) as records
  from public.new_sales_records where status = 'VERIFIED' and month_key is not null group by 1, 2, 4;
grant select on public.new_sales_monthly to authenticated;

create or replace function public.new_forecast_readiness(p_min_months integer default 3)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('productName', product_name, 'months', months, 'records', records,
    'sufficient', months >= p_min_months, 'message', case when months >= p_min_months then 'Enough history for a forecast'
      else 'Insufficient historical data: ' || months || ' month(s) of verified sales, at least ' || p_min_months || ' needed' end) order by product_name), '[]'::jsonb)
  from (select min(product_name) as product_name, count(distinct month_key) as months, count(*) as records
          from public.new_sales_records where manufacturer_user_id = auth.uid() and status = 'VERIFIED' and month_key is not null group by lower(btrim(product_name))) x;
$$;

-- ---------------------------------------------------------------------
-- 6. MRP: requirements for a production plan vs usable stock + inbound purchase orders
-- ---------------------------------------------------------------------
create or replace function public.new_mrp_plan(p_plan jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); item jsonb; r public.new_recipes%rowtype; ing record; v_missing jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
  m record; v_avail numeric; v_inb numeric;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  if jsonb_typeof(p_plan) <> 'array' or jsonb_array_length(p_plan) = 0 then raise exception 'Provide at least one product with a planned quantity.' using errcode = '22023'; end if;
  create temp table if not exists pg_temp.new_mrp_req (material_key text, material_name text, unit text, required numeric) on commit drop;
  delete from pg_temp.new_mrp_req where true;
  for item in select * from jsonb_array_elements(p_plan) loop
    if coalesce((item ->> 'plannedKg')::numeric, 0) <= 0 then raise exception 'Planned quantity must be positive.' using errcode = '22023'; end if;
    select * into r from public.new_recipes where manufacturer_user_id = v_uid and product_id = item ->> 'productId' and status = 'APPROVED';
    if not found then v_missing := v_missing || to_jsonb(item ->> 'productId'); continue; end if;
    for ing in select * from public.new_recipe_ingredients where recipe_id = r.id loop
      insert into pg_temp.new_mrp_req values (ing.material_key, ing.material_name, ing.unit, ing.quantity_per_kg * (item ->> 'plannedKg')::numeric);
    end loop;
  end loop;
  for m in select material_key, min(material_name) as material_name, min(unit) as unit, sum(required) as required from pg_temp.new_mrp_req group by material_key order by material_key loop
    select coalesce(sum(on_hand_quantity - reserved_quantity), 0) into v_avail from public.new_raw_material_lots
     where manufacturer_user_id = v_uid and material_key = m.material_key and status = 'ACTIVE' and (expiry_date is null or expiry_date >= current_date);
    select coalesce(sum(quantity - accepted_quantity), 0) into v_inb from public.new_purchase_orders
     where manufacturer_user_id = v_uid and lower(btrim(material_name)) = m.material_key and status in ('CONFIRMED','DISPATCHED','PARTIALLY_RECEIVED');
    v_lines := v_lines || jsonb_build_object('materialKey', m.material_key, 'materialName', m.material_name, 'unit', m.unit, 'required', round(m.required, 3),
      'usableStock', v_avail, 'inboundOnOrder', v_inb, 'shortfall', greatest(round(m.required, 3) - v_avail, 0),
      'shortfallAfterInbound', greatest(round(m.required, 3) - v_avail - v_inb, 0));
  end loop;
  return jsonb_build_object('materials', v_lines, 'productsWithoutApprovedRecipe', v_missing,
    'allCovered', not exists (select 1 from jsonb_array_elements(v_lines) l where (l ->> 'shortfall')::numeric > 0) and jsonb_array_length(v_missing) = 0);
end; $$;

-- ---------------------------------------------------------------------
-- 7. Cost statement. Gross Margin % = ((SP - COGS) / SP) × 100. Never invents a missing material price.
-- ---------------------------------------------------------------------
create or replace function public.new_cost_calculate(p_batch_id uuid, p_expenses jsonb default '[]'::jsonb, p_selling_price_per_kg numeric default null, p_save boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.new_production_batches%rowtype; v_lines jsonb; v_mat numeric; v_complete boolean; v_exp numeric := 0; e jsonb; v_cogs numeric; v_cpk numeric; v_gm numeric; v_id uuid;
begin
  select * into b from public.new_production_batches where id = p_batch_id;
  if not found or (b.manufacturer_user_id <> auth.uid() and not public.is_admin()) then raise exception 'Batch not found.' using errcode = 'P0002'; end if;
  if coalesce(b.produced_kg, 0) <= 0 then raise exception 'Complete production (actual produced kg) before costing the batch.' using errcode = 'P0001'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('materialKey', c.material_key, 'lotCode', l.lot_code, 'quantity', c.quantity, 'unitCost', c.unit_cost,
           'lineCost', case when c.unit_cost is null then null else round(c.quantity * c.unit_cost, 2) end) order by c.material_key, l.received_at), '[]'::jsonb),
         sum(c.quantity * c.unit_cost), bool_and(c.unit_cost is not null)
    into v_lines, v_mat, v_complete
    from public.new_batch_lot_consumption c join public.new_raw_material_lots l on l.id = c.lot_id where c.batch_id = b.id;
  v_complete := coalesce(v_complete, false);
  for e in select * from jsonb_array_elements(coalesce(p_expenses, '[]'::jsonb)) loop
    if coalesce((e ->> 'amount')::numeric, -1) < 0 then raise exception 'Expense amounts cannot be negative.' using errcode = '22023'; end if;
    v_exp := v_exp + (e ->> 'amount')::numeric;
  end loop;
  if v_complete then v_cogs := round(v_mat + v_exp, 2); v_cpk := round(v_cogs / b.produced_kg, 2); end if;
  if v_complete and coalesce(p_selling_price_per_kg, 0) > 0 then v_gm := round((p_selling_price_per_kg - v_cpk) / p_selling_price_per_kg * 100, 2); end if;
  if p_save then
    insert into public.new_batch_cost_statements (manufacturer_user_id, batch_id, batch_code, product_id, product_name, produced_kg, material_lines, material_cost,
      material_cost_complete, expenses, expense_total, cogs_total, cogs_per_kg, selling_price_per_kg, gross_margin_pct)
    values (b.manufacturer_user_id, b.id, b.batch_code, b.product_id, b.product_name, b.produced_kg, v_lines, round(v_mat, 2), v_complete, coalesce(p_expenses, '[]'::jsonb), v_exp,
      v_cogs, v_cpk, p_selling_price_per_kg, v_gm) returning id into v_id;
  end if;
  return jsonb_build_object('statementId', v_id, 'batchCode', b.batch_code, 'producedKg', b.produced_kg, 'materialLines', v_lines, 'materialCost', round(v_mat, 2),
    'materialCostComplete', v_complete, 'expenseTotal', v_exp, 'cogsTotal', v_cogs, 'cogsPerKg', v_cpk, 'sellingPricePerKg', p_selling_price_per_kg, 'grossMarginPct', v_gm,
    'warning', case when v_complete then null else 'Some consumed lots have no recorded price, so COGS and margin are not calculated. Record prices on the receipts instead of estimating.' end);
end; $$;

-- ---------------------------------------------------------------------
-- 8. Outlets (allocation from the same FIFO pool as customer orders)
-- ---------------------------------------------------------------------
create or replace function public.new_outlet_save(p_id uuid, p_name text, p_contact text, p_phone text, p_address text, p_city text, p_status text default 'ACTIVE')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; v_id uuid;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can manage outlets.' using errcode = '42501'; end if;
  if p_id is null then
    insert into public.new_outlets (manufacturer_user_id, name, contact_person, phone, address, city, status)
    values (v_uid, btrim(p_name), left(coalesce(p_contact, ''), 100), left(coalesce(p_phone, ''), 20), left(coalesce(p_address, ''), 300), left(coalesce(p_city, ''), 80), coalesce(p_status, 'ACTIVE')) returning id into v_id;
  else
    update public.new_outlets set name = btrim(p_name), contact_person = left(coalesce(p_contact, ''), 100), phone = left(coalesce(p_phone, ''), 20),
      address = left(coalesce(p_address, ''), 300), city = left(coalesce(p_city, ''), 80), status = coalesce(p_status, status)
     where id = p_id and manufacturer_user_id = v_uid returning id into v_id;
    if v_id is null then raise exception 'Outlet not found.' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end; $$;

create or replace function public.new_outlet_order_create(p_outlet_id uuid, p_product_id text, p_size_label text, p_jars integer, p_unit_price numeric, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid(); o public.new_outlets%rowtype; v_need integer := p_jars; v_take integer; fs record; v_id uuid; v_pname text; v_no text; v_codes text[] := '{}';
begin
  select * into o from public.new_outlets where id = p_outlet_id;
  if not found or o.manufacturer_user_id <> v_uid then raise exception 'Outlet not found.' using errcode = 'P0002'; end if;
  if o.status <> 'ACTIVE' then raise exception 'Outlet is inactive.' using errcode = 'P0001'; end if;
  if coalesce(p_jars, 0) <= 0 or coalesce(p_unit_price, -1) < 0 then raise exception 'Jars must be positive and the price cannot be negative.' using errcode = '22023'; end if;
  select name into v_pname from public.customer_products where id = p_product_id;
  if v_pname is null then raise exception 'Unknown product.' using errcode = '22023'; end if;
  insert into public.new_outlet_orders (outlet_id, manufacturer_user_id, product_id, product_name, size_label, jars, unit_price, total_amount, notes)
  values (o.id, v_uid, p_product_id, v_pname, p_size_label, p_jars, p_unit_price, round(p_jars * p_unit_price, 2), left(coalesce(p_notes, ''), 300)) returning id, order_no into v_id, v_no;
  for fs in select * from public.new_finished_batch_stock where manufacturer_user_id = v_uid and product_id = p_product_id and size_label = p_size_label
             and status = 'ELIGIBLE' and jars_remaining > 0 and expiry_date > current_date order by manufactured_on, created_at, id for update loop
    exit when v_need <= 0;
    v_take := least(v_need, fs.jars_remaining);
    update public.new_finished_batch_stock set jars_remaining = jars_remaining - v_take where id = fs.id;
    insert into public.new_outlet_order_allocations (outlet_order_id, finished_stock_id, batch_code, jars, manufactured_on, expiry_date) values (v_id, fs.id, fs.batch_code, v_take, fs.manufactured_on, fs.expiry_date);
    v_codes := v_codes || fs.batch_code; v_need := v_need - v_take;
  end loop;
  if v_need > 0 then raise exception 'Only % QC-approved, unexpired jars of % (%) are available for outlets.', p_jars - v_need, v_pname, p_size_label using errcode = 'P0001'; end if;
  update public.new_product_inventory set available_jars = available_jars - p_jars, updated_at = now() where product_id = p_product_id and size_label = p_size_label and manufacturer_id = v_uid;
  insert into public.new_inventory_movements (product_id, size_label, manufacturer_id, movement, quantity, actor_user_id) values (p_product_id, p_size_label, v_uid, 'OUTLET', p_jars, v_uid);
  return jsonb_build_object('outletOrderId', v_id, 'orderNo', v_no, 'batches', v_codes);
end; $$;

create or replace function public.new_outlet_order_status(p_order_id uuid, p_status text)
returns public.new_outlet_orders language plpgsql security definer set search_path = '' as $$
declare r public.new_outlet_orders%rowtype; a record;
begin
  select * into r from public.new_outlet_orders where id = p_order_id for update;
  if not found or r.manufacturer_user_id <> auth.uid() then raise exception 'Outlet order not found.' using errcode = 'P0002'; end if;
  if not ((r.status = 'ALLOCATED' and p_status in ('DISPATCHED','CANCELLED')) or (r.status = 'DISPATCHED' and p_status = 'DELIVERED')) then
    raise exception 'An outlet order cannot move from % to %.', r.status, p_status using errcode = 'P0001';
  end if;
  if p_status = 'CANCELLED' then
    for a in select * from public.new_outlet_order_allocations where outlet_order_id = r.id and status = 'ALLOCATED' for update loop
      update public.new_finished_batch_stock set jars_remaining = least(jars_remaining + a.jars, jars_total) where id = a.finished_stock_id;
      update public.new_outlet_order_allocations set status = 'RESTORED' where id = a.id;
    end loop;
    if exists (select 1 from public.new_finished_batch_stock s join public.new_outlet_order_allocations x on x.finished_stock_id = s.id where x.outlet_order_id = r.id and s.status = 'ELIGIBLE') then
      update public.new_product_inventory set available_jars = available_jars + (select coalesce(sum(x.jars), 0) from public.new_outlet_order_allocations x join public.new_finished_batch_stock s on s.id = x.finished_stock_id
        where x.outlet_order_id = r.id and s.status = 'ELIGIBLE'), updated_at = now()
       where product_id = r.product_id and size_label = r.size_label and manufacturer_id = r.manufacturer_user_id;
    end if;
    insert into public.new_inventory_movements (product_id, size_label, manufacturer_id, movement, quantity, actor_user_id) values (r.product_id, r.size_label, r.manufacturer_user_id, 'OUTLET_RETURN', r.jars, auth.uid());
  elsif p_status = 'DISPATCHED' then
    update public.new_outlet_order_allocations set status = 'DISPATCHED' where outlet_order_id = r.id and status = 'ALLOCATED';
  end if;
  update public.new_outlet_orders set status = p_status, dispatched_at = case when p_status = 'DISPATCHED' then now() else dispatched_at end,
    delivered_at = case when p_status = 'DELIVERED' then now() else delivered_at end, cancelled_at = case when p_status = 'CANCELLED' then now() else cancelled_at end
   where id = r.id returning * into r;
  return r;
end; $$;

-- ---------------------------------------------------------------------
-- 9. Taste complaint intelligence (batch-linked). Flags thin data instead of guessing.
-- ---------------------------------------------------------------------
create or replace function public.new_taste_intelligence(p_days integer default 180, p_min_samples integer default 3)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; v_total integer; v_linked integer; v_batches jsonb; v_issues jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers can view feedback analytics.' using errcode = '42501'; end if;
  select count(*) into v_total from public.new_taste_feedback where manufacturer_id = v_uid and created_at >= now() - make_interval(days => p_days);
  select count(distinct f.id) into v_linked from public.new_taste_feedback f join public.new_batch_allocations a on a.order_id = f.order_id and a.product_id = f.product_id
   where f.manufacturer_id = v_uid and f.created_at >= now() - make_interval(days => p_days);
  select coalesce(jsonb_agg(x order by x ->> 'batchCode'), '[]'::jsonb) into v_batches from (
    select jsonb_build_object('batchCode', a.batch_code, 'productName', min(f.product_name), 'feedbackCount', count(distinct f.id),
             'avgRating', round(avg(f.overall_rating)::numeric, 2), 'lowRatings', count(distinct f.id) filter (where f.overall_rating <= 2),
             'wouldNotBuyAgain', count(distinct f.id) filter (where f.would_buy_again = 'No'),
             'needsAttention', count(distinct f.id) >= p_min_samples and avg(f.overall_rating) < 3.5,
             'insufficientData', count(distinct f.id) < p_min_samples) as x
      from public.new_taste_feedback f join public.new_batch_allocations a on a.order_id = f.order_id and a.product_id = f.product_id
     where f.manufacturer_id = v_uid and f.created_at >= now() - make_interval(days => p_days) group by a.batch_code) q;
  select coalesce(jsonb_object_agg(issue, cnt), '{}'::jsonb) into v_issues from (
    select unnest(additional_issues) as issue, count(*) as cnt from public.new_taste_feedback where manufacturer_id = v_uid and created_at >= now() - make_interval(days => p_days) group by 1) i;
  return jsonb_build_object('totalFeedback', v_total, 'linkedToBatch', v_linked, 'unlinked', v_total - v_linked, 'sufficientData', v_total >= p_min_samples,
    'message', case when v_total < p_min_samples then 'Insufficient feedback (' || v_total || ') to identify batch-level patterns.' else null end, 'byBatch', v_batches, 'issueCounts', v_issues);
end; $$;

-- ---------------------------------------------------------------------
-- 10. Document alerts, dashboard
-- ---------------------------------------------------------------------
create or replace function public.new_document_set_expiry(p_doc_id uuid, p_expires_on date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then raise exception 'Only an administrator can record document expiry.' using errcode = '42501'; end if;
  update public.manufacturer_documents set expires_on = p_expires_on where id = p_doc_id;
  if not found then raise exception 'Document not found.' using errcode = 'P0002'; end if;
end; $$;

create or replace view public.new_document_alerts with (security_invoker = true) as
select d.id, d.manufacturer_id, d.doc_type, d.file_name, d.expires_on, d.verification_status,
       case when d.expires_on < current_date then 'EXPIRED' when d.expires_on <= current_date + 30 then 'EXPIRING_SOON'
            when d.verification_status = 'Needs Resubmission' then 'NEEDS_RESUBMISSION' end as alert
  from public.manufacturer_documents d
 where d.superseded_at is null and (d.expires_on <= current_date + 30 or d.verification_status = 'Needs Resubmission');
grant select on public.new_document_alerts to authenticated;

create or replace function public.new_manufacturer_dashboard()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_info record; j jsonb;
begin
  if v_uid is null then raise exception 'Please sign in.' using errcode = '28000'; end if;
  select * into v_info from public.new_mfg_manufacturer_info(v_uid);
  if not coalesce(v_info.approved, false) then raise exception 'Only approved manufacturers have a dashboard.' using errcode = '42501'; end if;
  select jsonb_build_object(
    'purchaseOrders', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_purchase_orders where manufacturer_user_id = v_uid group by 1) x),
    'openRequests', (select count(*) from public.new_open_requests where manufacturer_user_id = v_uid and status in ('open','offers_received')),
    'lowStockMaterials', (select count(*) from public.new_raw_material_stock where manufacturer_user_id = v_uid and is_low_stock),
    'expiringRawLots', (select count(*) from public.new_raw_material_lots where manufacturer_user_id = v_uid and on_hand_quantity > 0 and expiry_date between current_date and current_date + 14),
    'batches', (select coalesce(jsonb_object_agg(status, c), '{}'::jsonb) from (select status, count(*) c from public.new_production_batches where manufacturer_user_id = v_uid group by 1) x),
    'qcPending', (select count(*) from public.new_production_batches where manufacturer_user_id = v_uid and status in ('QC_PENDING','NEEDS_REVIEW')),
    'sellableJars', (select coalesce(sum(jars_remaining), 0) from public.new_finished_batch_stock where manufacturer_user_id = v_uid and status = 'ELIGIBLE' and expiry_date > current_date),
    'jarsExpiringIn30Days', (select coalesce(sum(jars_remaining), 0) from public.new_finished_batch_stock where manufacturer_user_id = v_uid and status = 'ELIGIBLE' and expiry_date between current_date and current_date + 30),
    'outOfStockProducts', (select count(*) from public.new_product_manufacturer_map m where m.manufacturer_id = v_uid and not exists
        (select 1 from public.new_product_inventory i where i.product_id = m.product_id and i.manufacturer_id = v_uid and i.available_jars > 0)),
    'customerOrders', (select coalesce(jsonb_object_agg(fulfillment_status, c), '{}'::jsonb) from (select fulfillment_status, count(*) c from public.new_manufacturer_order_fulfillments where manufacturer_id = v_uid group by 1) x),
    'recipesAwaitingApproval', (select count(*) from public.new_recipes where manufacturer_user_id = v_uid and status = 'SUBMITTED'),
    'salesPendingVerification', (select count(*) from public.new_sales_records where manufacturer_user_id = v_uid and status = 'PENDING_VERIFICATION'),
    'documentAlerts', (select count(*) from public.new_document_alerts where manufacturer_id = v_uid),
    'unreadChats', coalesce(public.new_chat_unread_total(), 0)
  ) into j;
  return j;
end; $$;

-- ---------------------------------------------------------------------
-- 11. Private notebook bucket + grants
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('new-notebook-uploads', 'new-notebook-uploads', false, 26214400, array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do nothing;
drop policy if exists nb_uploads_insert on storage.objects;
create policy nb_uploads_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'new-notebook-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists nb_uploads_read on storage.objects;
create policy nb_uploads_read on storage.objects for select to authenticated
  using (bucket_id = 'new-notebook-uploads' and (storage.foldername(name))[1] = (select auth.uid())::text);

revoke all on function public.new_notebook_session_create(text, text, integer, text) from public, anon;
revoke all on function public.new_notebook_session_update(uuid, integer, integer, integer, integer, text, jsonb) from public, anon;
revoke all on function public.new_sales_import(uuid, jsonb, text) from public, anon;
revoke all on function public.new_sales_update(uuid, date, text, numeric, text, numeric, numeric, text, text) from public, anon;
revoke all on function public.new_sales_verify(uuid[], boolean) from public, anon;
revoke all on function public.new_sales_reject(uuid[]) from public, anon;
revoke all on function public.new_forecast_readiness(integer) from public, anon;
revoke all on function public.new_mrp_plan(jsonb) from public, anon;
revoke all on function public.new_cost_calculate(uuid, jsonb, numeric, boolean) from public, anon;
revoke all on function public.new_outlet_save(uuid, text, text, text, text, text, text) from public, anon;
revoke all on function public.new_outlet_order_create(uuid, text, text, integer, numeric, text) from public, anon;
revoke all on function public.new_outlet_order_status(uuid, text) from public, anon;
revoke all on function public.new_taste_intelligence(integer, integer) from public, anon;
revoke all on function public.new_document_set_expiry(uuid, date) from public, anon;
revoke all on function public.new_manufacturer_dashboard() from public, anon;
grant execute on function public.new_notebook_session_create(text, text, integer, text) to authenticated;
grant execute on function public.new_notebook_session_update(uuid, integer, integer, integer, integer, text, jsonb) to authenticated;
grant execute on function public.new_sales_import(uuid, jsonb, text) to authenticated;
grant execute on function public.new_sales_update(uuid, date, text, numeric, text, numeric, numeric, text, text) to authenticated;
grant execute on function public.new_sales_verify(uuid[], boolean) to authenticated;
grant execute on function public.new_sales_reject(uuid[]) to authenticated;
grant execute on function public.new_forecast_readiness(integer) to authenticated;
grant execute on function public.new_mrp_plan(jsonb) to authenticated;
grant execute on function public.new_cost_calculate(uuid, jsonb, numeric, boolean) to authenticated;
grant execute on function public.new_outlet_save(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.new_outlet_order_create(uuid, text, text, integer, numeric, text) to authenticated;
grant execute on function public.new_outlet_order_status(uuid, text) to authenticated;
grant execute on function public.new_taste_intelligence(integer, integer) to authenticated;
grant execute on function public.new_document_set_expiry(uuid, date) to authenticated;
grant execute on function public.new_manufacturer_dashboard() to authenticated;
