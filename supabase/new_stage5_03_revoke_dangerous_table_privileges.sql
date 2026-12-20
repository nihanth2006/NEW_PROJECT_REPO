-- PicklePro Stage 5 — defence in depth: remove TRUNCATE / REFERENCES / TRIGGER from client roles on every public table.
-- STATUS: APPLIED to live Supabase (user-approved "Apply both migrations"); verified: all 53 base tables clean, TRUNCATE denied (42501) for every persona and anon. Views handled by new_stage5_04 (proposed).
-- Why: live check found anon with TRUNCATE on 53 tables and authenticated with TRUNCATE on 53 (REFERENCES/TRIGGER on 54/65).
-- TRUNCATE is not subject to RLS. PostgREST does not expose it, so this is not exploitable through the API today, but any direct SQL
-- connection with a client role (or a future endpoint) would be able to wipe a table. Clients never need these privileges:
-- all writes go through RLS-checked DML or SECURITY DEFINER functions that run as the table owner.
-- Idempotent. Does not touch SELECT/INSERT/UPDATE/DELETE grants, policies, or service_role/postgres.
-- Re-run after future migrations that create tables (Supabase default privileges re-grant these to new tables).
-- ROLLBACK: grant truncate, references, trigger on all tables in schema public to anon, authenticated;  (not recommended)

do $$
declare r record;
begin
  for r in select schemaname, tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke truncate, references, trigger on table %I.%I from anon, authenticated', r.schemaname, r.tablename);
  end loop;
end $$;
