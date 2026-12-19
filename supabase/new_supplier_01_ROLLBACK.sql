-- ROLLBACK for new_supplier_01_shipments_invoices_ledger.sql. REFERENCE ONLY - never applied automatically.
-- Safe by construction: aborts (changing nothing) if any new table already holds business rows, because dropping them would delete data.
-- If rows exist, use ONLY the "policy-only rollback" at the bottom, which reverts the privacy change and keeps all data.
begin;
do $$ declare t text; n bigint; begin
  foreach t in array array['new_shipments','new_shipment_stage_history','new_supplier_invoices','new_supplier_invoice_receipts','new_stock_transfers'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n > 0 then raise exception 'Rollback aborted: % holds % rows. Use the policy-only rollback instead.', t, n; end if;
  end loop;
  if exists (select 1 from public.new_ingredient_categories where updated_at > created_at + interval '1 second') then
    raise exception 'Rollback aborted: admin-edited categories exist.';
  end if;
end $$;

-- storage: bucket must be empty
do $$ begin
  if exists (select 1 from storage.objects where bucket_id = 'new-shipment-proofs') then raise exception 'Rollback aborted: proof files exist.'; end if;
end $$;
drop policy if exists new_ship_proof_insert on storage.objects;
drop policy if exists new_ship_proof_read on storage.objects;
delete from storage.buckets where id = 'new-shipment-proofs';

drop view if exists public.new_supplier_receivables, public.new_godown_inventory, public.new_godown_stock_ledger;
drop function if exists public.new_supplier_record_receipt(uuid, numeric, text, text, date, text);
drop function if exists public.new_supplier_generate_invoice(uuid, numeric, date, text);
drop function if exists public.new_ship_advance(uuid, text, jsonb);
drop function if exists public.new_ship_create(uuid, numeric, uuid, uuid);
drop function if exists public.new_ship_stage_order(text);
drop function if exists public.new_supplier_confirm_po(uuid);
drop function if exists public.new_transfer_stock(uuid, uuid, numeric, text);
drop function if exists public.new_update_godown_and_sync_ingredients(uuid, text, text, text, text, text, text, text, numeric, text, text, jsonb);
drop table if exists public.new_supplier_invoice_receipts, public.new_supplier_invoices,
  public.new_shipment_stage_history, public.new_shipments, public.new_stock_transfers, public.new_ingredient_categories cascade;
drop sequence if exists public.new_shipment_seq, public.new_supplier_invoice_seq;

alter table public.new_purchase_orders drop column if exists supplier_confirmed_at;
drop trigger if exists new_ingredient_category_check on public.new_supplier_ingredients;
drop function if exists public.new_ingredient_category_check();
alter table public.new_supplier_ingredients alter column ingredient_category set default 'Spices & Chillies';
drop trigger if exists new_godown_delete_guard on public.new_supplier_godowns;
drop function if exists public.new_godown_delete_guard();
alter table public.new_supplier_godowns drop column if exists contact_person, drop column if exists contact_number,
  drop column if exists storage_capacity_kg, drop column if exists godown_type, drop column if exists registration_details,
  drop column if exists photo_paths;
drop function if exists public.new_supplier_audit(uuid, text, text, text, text);

-- supplier type: revert only if no row uses the new value
do $$ begin
  if exists (select 1 from public.supplier_profiles where supplier_type = 'Registered Supplier Business') then
    raise exception 'Rollback aborted: suppliers registered as Registered Supplier Business exist.'; end if;
end $$;
alter table public.supplier_profiles drop constraint if exists supplier_profiles_supplier_type_check;
alter table public.supplier_profiles add constraint supplier_profiles_supplier_type_check
  check (supplier_type = any (array['Farmer Producer Organization','Agricultural Cooperative','Individual Farmer']));

-- privacy policy back to the pre-migration definition (see also policy-only rollback)
drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));
commit;

-- ------------------------------------------------------------------
-- POLICY-ONLY ROLLBACK (data-safe; use when the privacy change must be reverted but business rows exist):
--   begin;
--   drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
--   create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
--     using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));
--   commit;
