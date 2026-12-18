-- Trigger functions are never meant to be called by clients: remove EXECUTE from public/anon/authenticated.
-- Triggers keep firing (EXECUTE is only checked at CREATE TRIGGER time).
do $$ declare f text; begin
foreach f in array array['new_conversation_guard','new_message_after_insert','new_message_guard','new_open_request_guard','new_open_request_offer_after','new_open_request_offer_guard','new_po_history_trigger','new_quotation_after','new_quotation_guard','new_requirement_guard','new_requirement_notify','new_supplier_ingredient_guard','new_supplier_ingredient_log'] loop
execute format('revoke execute on function public.%I() from public, anon, authenticated', f);
end loop; end $$;
