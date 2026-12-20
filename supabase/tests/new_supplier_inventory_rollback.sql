-- Supplier inventory consistency test, run live and always rolled back (ends with RAISE 'INV_RESULT:<json>').
-- Covers godown ownership, listing creation under the ingredient guard, godown-to-godown transfer, ledger rows,
-- the new_godown_inventory view totals, capacity checks, and cross-supplier / customer isolation.
do $inv$
declare
  mfg  constant uuid := '11111111-0000-4000-8000-000000000002';
  supA constant uuid := '11111111-0000-4000-8000-000000000003';
  supB constant uuid := '11111111-0000-4000-8000-000000000006';
  cust constant uuid := '11111111-0000-4000-8000-000000000001';
  res jsonb := '{}'::jsonb;
  g1 uuid; g2 uuid; ing uuid; v_cnt int; v_num numeric; v_txt text; r record;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', supA, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  insert into public.new_supplier_godowns (supplier_user_id, godown_name, city, state, storage_capacity_kg)
  values (supA, 'E2E INV Godown 1', 'E2E', 'E2E', 100) returning id into g1;
  insert into public.new_supplier_godowns (supplier_user_id, godown_name, city, state, storage_capacity_kg)
  values (supA, 'E2E INV Godown 2', 'E2E', 'E2E', 100) returning id into g2;
  res := res || jsonb_build_object('01_approved_supplier_creates_godowns', g1 is not null and g2 is not null);

  insert into public.new_supplier_ingredients (supplier_user_id, godown_id, ingredient_name, total_quantity_kg, available_quantity_kg, price_per_kg)
  values (supB, g1, 'E2E INV Chilli', 40, 40, 150) returning id, supplier_user_id::text into ing, v_txt;
  res := res || jsonb_build_object('02_listing_owner_forced_to_session', v_txt = supA::text);

  select stored_kg, available_kg into r from public.new_godown_inventory where godown_id = g1;
  res := res || jsonb_build_object('03_view_totals_match_listing', r.stored_kg = 40 and r.available_kg = 40);

  begin
    perform public.new_transfer_stock(ing, g2, 41, 'E2E too much');
    res := res || jsonb_build_object('04_transfer_over_available_refused', false);
  exception when others then res := res || jsonb_build_object('04_transfer_over_available_refused', true);
  end;
  perform public.new_transfer_stock(ing, g2, 15, 'E2E transfer');
  select coalesce(sum(stored_kg), 0) into v_num from public.new_godown_inventory where godown_id in (g1, g2);
  res := res || jsonb_build_object('05_transfer_conserves_total_stock', v_num = 40);
  select stored_kg into v_num from public.new_godown_inventory where godown_id = g2;
  res := res || jsonb_build_object('06_destination_holds_transferred_qty', v_num = 15);
  select count(*) into v_cnt from public.new_ingredient_stock_logs l
    join public.new_supplier_ingredients i on i.id = l.ingredient_id where i.ingredient_name like 'E2E INV Chilli%';
  res := res || jsonb_build_object('07_ledger_rows_written', v_cnt);

  begin
    perform public.new_update_godown_and_sync_ingredients(g1, 'E2E INV Godown 1', null, null, null, null, null, null, 10, null, null, null);
    res := res || jsonb_build_object('08_capacity_below_stock_refused', false);
  exception when others then res := res || jsonb_build_object('08_capacity_below_stock_refused', true);
  end;

  -- Isolation: supplier B, customer.
  perform set_config('request.jwt.claims', json_build_object('sub', supB, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_godowns where id in (g1, g2);
  res := res || jsonb_build_object('09_other_supplier_cannot_see_godowns', v_cnt = 0);
  begin
    perform public.new_transfer_stock(ing, g1, 1, 'E2E attack');
    res := res || jsonb_build_object('10_other_supplier_cannot_transfer', false);
  exception when others then res := res || jsonb_build_object('10_other_supplier_cannot_transfer', true);
  end;
  update public.new_supplier_ingredients set available_quantity_kg = 9999 where id = ing;
  get diagnostics v_cnt = row_count;
  res := res || jsonb_build_object('11_other_supplier_cannot_edit_listing', v_cnt = 0);
  begin
    insert into public.new_supplier_godowns (supplier_user_id, godown_name) values (supB, 'E2E INV draft');
    res := res || jsonb_build_object('12_draft_supplier_cannot_create_godown', false);
  exception when others then res := res || jsonb_build_object('12_draft_supplier_cannot_create_godown', true);
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', cust, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_ingredients where id = ing;
  res := res || jsonb_build_object('13_customer_cannot_see_listing', v_cnt = 0);
  perform set_config('request.jwt.claims', json_build_object('sub', mfg, 'role', 'authenticated')::text, true);
  select count(*) into v_cnt from public.new_supplier_ingredients where id = ing;
  res := res || jsonb_build_object('14_approved_manufacturer_sees_active_listing', v_cnt = 1);

  raise exception 'INV_RESULT:%', res::text;
end
$inv$;
