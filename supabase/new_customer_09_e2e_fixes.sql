-- =============================================================================
-- PicklePro Customer Module · 09 · fixes found by the live E2E run
-- Non-destructive: replaces one RLS policy (same visibility) and adds one grant.
-- =============================================================================

-- 1) Anonymous catalogue reads failed with "permission denied for function is_admin":
--    Phase 1 (correctly) revoked is_admin() from anon, but products_public_read evaluated it for anon too.
--    Split into an anon policy (active products only) and an authenticated policy (active, or any for admins).
drop policy if exists products_public_read on public.customer_products;
drop policy if exists products_anon_read on public.customer_products;
drop policy if exists products_auth_read on public.customer_products;
create policy products_anon_read on public.customer_products for select to anon using (is_active);
create policy products_auth_read on public.customer_products for select to authenticated using (is_active or public.is_admin());

-- 2) Customers insert support tickets directly (RLS: user_id = auth.uid()); the ticket_number default
--    calls nextval() on this sequence, which needs USAGE for the authenticated role.
grant usage on sequence public.new_support_ticket_seq to authenticated;
