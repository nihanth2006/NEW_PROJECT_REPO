-- PicklePro customer module · 08 · service_role grants (additive, non-destructive)
-- This project does not grant table privileges to service_role by default. The customer-module Edge Functions use
-- the service-role client server-side only (never exposed to clients) for: authorised cross-user reads
-- (manufacturer-scoped order views, admin queues), payment/refund bookkeeping and webhook idempotency.
-- RLS still governs every anon/authenticated access; this changes nothing for clients.
do $$
declare t text;
begin
  foreach t in array array[
    'categories','customer_products','product_images','new_product_manufacturer_map','new_product_inventory',
    'new_inventory_movements','new_combo_offers','new_combo_offer_items','new_promo_codes','new_checkout_settings',
    'new_customer_admin_audit_logs','customer_addresses','customer_wishlist','customer_cart_items','new_delivery_slots',
    'customer_orders','new_manufacturer_order_fulfillments','order_items','new_order_status_history','new_order_invoices',
    'new_batch_allocations','new_payments','new_payment_events','new_razorpay_webhook_events','new_refunds',
    'new_taste_feedback','new_taste_feedback_investigations','new_customer_stock_notifications','new_restock_alert_events',
    'customer_returns','customer_complaints','new_support_tickets'] loop
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to service_role;
