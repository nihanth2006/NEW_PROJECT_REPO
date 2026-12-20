-- Removes the labelled data created by supabase/tests/new_razorpay_b2b_payment_test.cjs (and the PO detail
-- browser check). Only conversations whose request_id starts with 'E2E-PAY-' between the fixed test manufacturer
-- and test supplier are touched, with their POs, payment requests/history, chat rows, invoices and notifications.
-- Razorpay test-mode orders/payments stay in the Razorpay TEST dashboard (test mode only; no real money moved).
-- Run as the database owner.
begin;
create temp table e2e_pay_conv on commit drop as
  select id from public.new_business_conversations
  where request_id like 'E2E-PAY-%'
    and manufacturer_user_id = '11111111-0000-4000-8000-000000000002'
    and supplier_user_id = '11111111-0000-4000-8000-000000000003';
-- POs that were received into inventory (new_po_detail_browser_test.cjs) own raw-material lots and append-only
-- ledger rows (new_ledger_immutable). Those are never deleted or bypassed: such POs and their conversation stay
-- as labelled E2E-PAY-UI-* records; everything else is removed.
create temp table e2e_pay_conv0 on commit drop as select id from e2e_pay_conv;
create temp table e2e_pay_po on commit drop as
  select id from public.new_purchase_orders p where conversation_id in (select id from e2e_pay_conv0)
    and not exists (select 1 from public.new_raw_material_lots l where l.purchase_order_id = p.id);
drop table e2e_pay_conv;
create temp table e2e_pay_conv on commit drop as
  select id from e2e_pay_conv0 c where not exists
    (select 1 from public.new_purchase_orders p where p.conversation_id = c.id and p.id not in (select id from e2e_pay_po));

delete from public.notifications n using public.new_business_messages m
  where m.conversation_id in (select id from e2e_pay_conv) and n.event_key = 'chat:' || m.id;
delete from public.notifications n using public.new_business_chat_quotations q
  where q.conversation_id in (select id from e2e_pay_conv) and n.event_key like 'quo:' || q.id || ':%';
delete from public.notifications n using public.new_supplier_invoices i
  where i.purchase_order_id in (select id from e2e_pay_po) and n.event_key = 'inv:' || i.id;
delete from public.notifications where order_id in (select id::text from e2e_pay_po);

delete from public.new_supplier_invoice_receipts where invoice_id in
  (select id from public.new_supplier_invoices where purchase_order_id in (select id from e2e_pay_po));
delete from public.new_supplier_invoices where purchase_order_id in (select id from e2e_pay_po) and parent_invoice_id is not null;
delete from public.new_supplier_invoices where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_material_receipts where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_shipments where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_supplier_payment_history where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_supplier_payment_requests where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_purchase_order_history where purchase_order_id in (select id from e2e_pay_po);
delete from public.new_purchase_orders where id in (select id from e2e_pay_po);
delete from public.new_business_messages where conversation_id in (select id from e2e_pay_conv);
delete from public.new_business_chat_quotations where conversation_id in (select id from e2e_pay_conv);
delete from public.new_business_conversations where id in (select id from e2e_pay_conv);
commit;
