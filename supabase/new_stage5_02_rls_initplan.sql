-- PicklePro Stage 5 — RLS initplan optimisation (advisor lint 0003_auth_rls_initplan, 22 policies).
-- STATUS: APPLIED to live Supabase (user-approved "Apply both migrations"); verified: 0 policies with unwrapped auth.uid(), advisor lint cleared, persona access unchanged.
-- Rewrites ONLY `auth.uid()` -> `(select auth.uid())` inside the 22 flagged policies so Postgres evaluates it once per statement,
-- not once per row. Same roles, same command, same permissive mode, identical logic: authorization behaviour is unchanged.
-- is_admin()/new_is_my_fulfillment() are intentionally left as they are (not flagged; unchanged semantics).
-- ALTER POLICY keeps the policy (no drop window where a table is unprotected).
-- ROLLBACK: see the block at the end (restores the original expressions).

alter policy addresses_own on public.customer_addresses
  using ((user_id = (select auth.uid())))
  with check ((user_id = (select auth.uid())));
alter policy cart_own on public.customer_cart_items
  using ((user_id = (select auth.uid())))
  with check ((user_id = (select auth.uid())));
alter policy complaints_own_insert on public.customer_complaints
  with check ((user_id = (select auth.uid())));
alter policy complaints_own_read on public.customer_complaints
  using (((user_id = (select auth.uid())) OR is_admin()));
alter policy orders_customer_read on public.customer_orders
  using (((user_id = (select auth.uid())) OR is_admin()));
alter policy returns_read on public.customer_returns
  using (((user_id = (select auth.uid())) OR (manufacturer_id = (select auth.uid())) OR is_admin()));
alter policy wishlist_own on public.customer_wishlist
  using ((user_id = (select auth.uid())))
  with check ((user_id = (select auth.uid())));
alter policy alloc_read on public.new_batch_allocations
  using (((manufacturer_id = (select auth.uid())) OR (EXISTS ( SELECT 1
   FROM customer_orders o
  WHERE ((o.id = new_batch_allocations.order_id) AND (o.user_id = (select auth.uid()))))) OR is_admin()));
alter policy stock_sub_own on public.new_customer_stock_notifications
  using ((user_id = (select auth.uid())));
alter policy inv_mov_read on public.new_inventory_movements
  using (((manufacturer_id = (select auth.uid())) OR is_admin()));
alter policy fulfil_read on public.new_manufacturer_order_fulfillments
  using ((((manufacturer_id = (select auth.uid())) AND visible_to_manufacturer) OR (EXISTS ( SELECT 1
   FROM customer_orders o
  WHERE ((o.id = new_manufacturer_order_fulfillments.order_id) AND (o.user_id = (select auth.uid()))))) OR is_admin()));
alter policy invoices_read on public.new_order_invoices
  using (((EXISTS ( SELECT 1
   FROM customer_orders o
  WHERE ((o.id = new_order_invoices.order_id) AND (o.user_id = (select auth.uid()))))) OR is_admin()));
alter policy history_read on public.new_order_status_history
  using (((EXISTS ( SELECT 1
   FROM customer_orders o
  WHERE ((o.id = new_order_status_history.order_id) AND (o.user_id = (select auth.uid()))))) OR ((fulfillment_id IS NOT NULL) AND new_is_my_fulfillment(fulfillment_id)) OR is_admin()));
alter policy payments_read on public.new_payments
  using (((user_id = (select auth.uid())) OR is_admin()));
alter policy inventory_read on public.new_product_inventory
  using (((manufacturer_id = (select auth.uid())) OR is_admin()));
alter policy pmm_read on public.new_product_manufacturer_map
  using (((manufacturer_id = (select auth.uid())) OR is_admin()));
alter policy refunds_read on public.new_refunds
  using (((user_id = (select auth.uid())) OR is_admin()));
alter policy restock_events_own on public.new_restock_alert_events
  using ((user_id = (select auth.uid())));
alter policy support_insert on public.new_support_tickets
  with check ((user_id = (select auth.uid())));
alter policy support_read on public.new_support_tickets
  using (((user_id = (select auth.uid())) OR is_admin()));
alter policy taste_fb_customer_read on public.new_taste_feedback
  using (((customer_id = (select auth.uid())) OR is_admin()));
alter policy order_items_read on public.order_items
  using ((new_is_my_fulfillment(fulfillment_id) OR (EXISTS ( SELECT 1
   FROM customer_orders o
  WHERE ((o.id = order_items.order_id) AND (o.user_id = (select auth.uid()))))) OR is_admin()));

-- ROLLBACK (run only to undo; restores direct auth.uid() calls):
-- alter policy addresses_own on public.customer_addresses
--   using ((user_id = auth.uid()))
--   with check ((user_id = auth.uid()));
-- alter policy cart_own on public.customer_cart_items
--   using ((user_id = auth.uid()))
--   with check ((user_id = auth.uid()));
-- alter policy complaints_own_insert on public.customer_complaints
--   with check ((user_id = auth.uid()));
-- alter policy complaints_own_read on public.customer_complaints
--   using (((user_id = auth.uid()) OR is_admin()));
-- alter policy orders_customer_read on public.customer_orders
--   using (((user_id = auth.uid()) OR is_admin()));
-- alter policy returns_read on public.customer_returns
--   using (((user_id = auth.uid()) OR (manufacturer_id = auth.uid()) OR is_admin()));
-- alter policy wishlist_own on public.customer_wishlist
--   using ((user_id = auth.uid()))
--   with check ((user_id = auth.uid()));
-- alter policy alloc_read on public.new_batch_allocations
--   using (((manufacturer_id = auth.uid()) OR (EXISTS ( SELECT 1
--    FROM customer_orders o
--   WHERE ((o.id = new_batch_allocations.order_id) AND (o.user_id = auth.uid())))) OR is_admin()));
-- alter policy stock_sub_own on public.new_customer_stock_notifications
--   using ((user_id = auth.uid()));
-- alter policy inv_mov_read on public.new_inventory_movements
--   using (((manufacturer_id = auth.uid()) OR is_admin()));
-- alter policy fulfil_read on public.new_manufacturer_order_fulfillments
--   using ((((manufacturer_id = auth.uid()) AND visible_to_manufacturer) OR (EXISTS ( SELECT 1
--    FROM customer_orders o
--   WHERE ((o.id = new_manufacturer_order_fulfillments.order_id) AND (o.user_id = auth.uid())))) OR is_admin()));
-- alter policy invoices_read on public.new_order_invoices
--   using (((EXISTS ( SELECT 1
--    FROM customer_orders o
--   WHERE ((o.id = new_order_invoices.order_id) AND (o.user_id = auth.uid())))) OR is_admin()));
-- alter policy history_read on public.new_order_status_history
--   using (((EXISTS ( SELECT 1
--    FROM customer_orders o
--   WHERE ((o.id = new_order_status_history.order_id) AND (o.user_id = auth.uid())))) OR ((fulfillment_id IS NOT NULL) AND new_is_my_fulfillment(fulfillment_id)) OR is_admin()));
-- alter policy payments_read on public.new_payments
--   using (((user_id = auth.uid()) OR is_admin()));
-- alter policy inventory_read on public.new_product_inventory
--   using (((manufacturer_id = auth.uid()) OR is_admin()));
-- alter policy pmm_read on public.new_product_manufacturer_map
--   using (((manufacturer_id = auth.uid()) OR is_admin()));
-- alter policy refunds_read on public.new_refunds
--   using (((user_id = auth.uid()) OR is_admin()));
-- alter policy restock_events_own on public.new_restock_alert_events
--   using ((user_id = auth.uid()));
-- alter policy support_insert on public.new_support_tickets
--   with check ((user_id = auth.uid()));
-- alter policy support_read on public.new_support_tickets
--   using (((user_id = auth.uid()) OR is_admin()));
-- alter policy taste_fb_customer_read on public.new_taste_feedback
--   using (((customer_id = auth.uid()) OR is_admin()));
-- alter policy order_items_read on public.order_items
--   using ((new_is_my_fulfillment(fulfillment_id) OR (EXISTS ( SELECT 1
--    FROM customer_orders o
--   WHERE ((o.id = order_items.order_id) AND (o.user_id = auth.uid())))) OR is_admin()));
