-- PicklePro Stage 5 — follow-up to new_stage5_03: the same revoke for the 4 public views (pg_tables excludes views).
-- STATUS: PROPOSED. NOT applied to live Supabase. Apply only after explicit approval.
-- Live check after stage5_03 found 24 remaining TRUNCATE/REFERENCES/TRIGGER grants, all on views
-- (new_document_alerts, new_raw_material_stock, new_recipe_coverage, new_sales_monthly). TRUNCATE on a view only errors, so risk is nil;
-- this makes the privilege audit clean. SELECT grants and security_invoker settings are untouched. Idempotent.
-- ROLLBACK: grant truncate, references, trigger on <view> to anon, authenticated;
do $$
declare r record;
begin
  for r in select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('v', 'm') loop
    execute format('revoke truncate, references, trigger on table %I.%I from anon, authenticated', r.nspname, r.relname);
  end loop;
end $$;
