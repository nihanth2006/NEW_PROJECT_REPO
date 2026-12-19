-- PicklePro Stage 5 — finding F4: revoke the MAINTAIN privilege (Postgres 17: VACUUM, ANALYZE, REINDEX, CLUSTER, REFRESH MATERIALIZED VIEW,
-- LOCK TABLE) from the client roles anon and authenticated on every relation in schema public.
-- STATUS: PROPOSED. NOT applied to live Supabase. NOT executed anywhere yet: the shadow database is Postgres 16, which has no MAINTAIN
-- privilege (the keyword is a syntax error there), so this has only been reviewed, not run. Run it first on a Postgres 17 copy/branch,
-- or apply after approval and verify with new_stage5_05_privilege_tests.sql (read-only) on live.
-- Live evidence (2026-12-19): anon holds MAINTAIN on 50 tables + 4 views; authenticated on 61 tables + 4 views. None of these commands is
-- reachable through PostgREST, so this is defence in depth. Clients never need it: maintenance is done by the platform/owner.
-- Scope: only the MAINTAIN privilege, only anon and authenticated, only relations in schema public (tables, partitioned tables, views,
-- materialized views). No data, policy, structure, function or other-privilege changes (SELECT/INSERT/UPDATE/DELETE untouched). Idempotent.
-- ROLLBACK (not recommended): grant maintain on <relation> to anon, authenticated;
-- Note: new tables get these grants again from Supabase default privileges; re-run after migrations that create relations.

do $$
declare r record;
begin
  for r in select n.nspname, c.relname
             from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') loop
    execute format('revoke maintain on table %I.%I from anon, authenticated', r.nspname, r.relname);
  end loop;
end $$;
