-- PicklePro Stage 5 — follow-up to new_stage5_03: revoke TRUNCATE, REFERENCES and TRIGGER from anon and authenticated on exactly four views.
-- STATUS: APPLIED to live Supabase (user-approved) as migration new_stage5_04_revoke_view_privileges; verified: 0 TRUNCATE/REFERENCES/TRIGGER grants left in schema public.
-- Live check after stage5_03 found 24 remaining grants (4 views x 2 roles x 3 privileges). TRUNCATE on a view only errors, so risk is nil;
-- this makes the privilege audit clean. Touches NOTHING else: no data, no policies, no structure, no SELECT/other grants
-- (MAINTAIN is deliberately left as is), no security_invoker settings, no other objects. Idempotent.
-- ROLLBACK: grant truncate, references, trigger on public.<view> to anon, authenticated;  (not recommended)

revoke truncate, references, trigger on table public.new_document_alerts   from anon, authenticated;
revoke truncate, references, trigger on table public.new_raw_material_stock from anon, authenticated;
revoke truncate, references, trigger on table public.new_recipe_coverage   from anon, authenticated;
revoke truncate, references, trigger on table public.new_sales_monthly     from anon, authenticated;
