-- PicklePro Customer Module — Migration 07: expire unpaid Razorpay orders every 5 minutes.
-- Releases reserved stock and delivery-slot bookings of online orders whose 30-minute payment window passed.
-- Remove with: select cron.unschedule('new-expire-unpaid-orders');
create extension if not exists pg_cron;
select cron.schedule('new-expire-unpaid-orders', '*/5 * * * *', $$select public.new_expire_unpaid_orders()$$);
