-- Removes the labelled test data created by supabase/tests/new_business_chat_edge_test.mjs.
-- Only conversations whose request_id starts with 'E2E-CHAT-' between the fixed test accounts are touched.
-- Run as the database owner (messages are immutable for users and users have no delete grant).
begin;
create temp table e2e_conv on commit drop as
  select id from public.new_business_conversations
  where request_id like 'E2E-CHAT-%'
    and manufacturer_user_id = '11111111-0000-4000-8000-000000000002'
    and supplier_user_id = '11111111-0000-4000-8000-000000000003';
delete from public.notifications n
  using public.new_business_messages m
  where m.conversation_id in (select id from e2e_conv) and n.event_key = 'chat:' || m.id;
delete from public.notifications n
  using public.new_business_chat_quotations q
  where q.conversation_id in (select id from e2e_conv) and n.event_key like 'quo:' || q.id || ':%';
delete from public.new_business_messages where conversation_id in (select id from e2e_conv);
delete from public.new_business_chat_quotations where conversation_id in (select id from e2e_conv);
set local storage.allow_delete_query = 'true';
delete from storage.objects where bucket_id = 'business-chat-attachments' and split_part(name, '/', 1) in (select id from e2e_conv);
delete from public.new_business_conversations where id in (select id from e2e_conv);
commit;
