-- PicklePro supplier listing privacy (PROPOSED, separate from new_supplier_01; needs explicit approval for live).
-- Old (live): select allowed when is_active AND (approved manufacturer OR approved supplier) -> any approved supplier could read
--   other suppliers' active listings (prices, quantities, godown addresses).
-- New: approved manufacturers only (marketplace discovery unchanged). Owners and admins keep access through ingredients_owner_rw.
-- No screen or workflow depends on this change. Rollback: re-create the old policy (see bottom).
begin;
drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
  using (is_active and (select public.is_approved_manufacturer()));
commit;

-- ROLLBACK:
--   begin;
--   drop policy if exists ingredients_market_read on public.new_supplier_ingredients;
--   create policy ingredients_market_read on public.new_supplier_ingredients for select to authenticated
--     using (is_active and ((select public.is_approved_manufacturer()) or (select public.is_approved_supplier())));
--   commit;
