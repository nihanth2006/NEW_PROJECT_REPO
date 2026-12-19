#!/usr/bin/env bash
# Shadow test run for the supplier listing privacy migration (supabase/new_supplier_02_listing_privacy_policy.sql).
# LOCAL POSTGRESQL ONLY. It never connects to Supabase or any remote host.
#   1. baseline database: policy as live today, fixtures, access matrix, write tests
#   2. candidate database (copy of baseline): the migration file applied unchanged, applied a second time (idempotency)
#      then matrix and write tests
#   3. rollback database (copy of candidate): the rollback block from the migration file applied, then matrix
#      must equal the baseline matrix
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../../.." && pwd)"
SHADOW="$REPO/supabase/tests/shadow"
MIGRATION="$REPO/supabase/new_supplier_02_listing_privacy_policy.sql"
PG_USER="${PG_USER:-postgres}"

run_psql() { runuser -u "$PG_USER" -- psql -X -q -v ON_ERROR_STOP=1 "$@"; }
recreate_db() { runuser -u "$PG_USER" -- dropdb --if-exists "$1"; }
clone_db() { runuser -u "$PG_USER" -- createdb -T "$1" "$2"; }

echo "== 1. baseline (policy as live today)"
recreate_db shadow_base
runuser -u "$PG_USER" -- createdb shadow_base
run_psql -d shadow_base -f "$SHADOW/new_supplier_privacy_harness.sql"
run_psql -d shadow_base -f "$SHADOW/new_supplier_privacy_fixtures.sql"
run_psql -d shadow_base -v phase=before -v expect=old -f "$SHADOW/new_supplier_privacy_matrix.sql"
run_psql -d shadow_base -f "$SHADOW/new_supplier_privacy_writes.sql"

echo "== 2. candidate (migration applied unchanged, then again for idempotency)"
recreate_db shadow_new
clone_db shadow_base shadow_new
run_psql -d shadow_new -f "$MIGRATION"
run_psql -d shadow_new -f "$MIGRATION"
run_psql -d shadow_new -v phase=after -v expect=new -f "$SHADOW/new_supplier_privacy_matrix.sql"
run_psql -d shadow_new -f "$SHADOW/new_supplier_privacy_writes.sql"

echo "== 3. rollback (rollback block from the migration file, extracted unchanged)"
recreate_db shadow_rb
clone_db shadow_new shadow_rb
sed -n '/^-- ROLLBACK:/,$p' "$MIGRATION" | tail -n +2 | sed -e 's/^--   //' > "$SHADOW/.rollback_extracted.sql"
run_psql -d shadow_rb -f "$SHADOW/.rollback_extracted.sql"
run_psql -d shadow_rb -v phase=rolled_back -v expect=old -f "$SHADOW/new_supplier_privacy_matrix.sql"
run_psql -d shadow_rb -f "$SHADOW/new_supplier_privacy_writes.sql"
rm -f "$SHADOW/.rollback_extracted.sql"

echo "== 4. comparison"
mismatches=$(runuser -u "$PG_USER" -- psql -X -At -d shadow_rb -c "select count(*) from ((select who, listings, godowns from shadow_matrix where phase='before' except select who, listings, godowns from shadow_matrix where phase='rolled_back') union all (select who, listings, godowns from shadow_matrix where phase='rolled_back' except select who, listings, godowns from shadow_matrix where phase='before')) d;")
echo "rollback mismatches vs baseline: $mismatches"
if [ "$mismatches" != "0" ]; then echo "ROLLBACK FAIL"; exit 1; fi
run_psql -d shadow_rb -c "select phase, who, listings, godowns from shadow_matrix order by who, phase;"

echo "== 5. policy definitions after migration"
run_psql -d shadow_new -c "select policyname, cmd, roles, qual, with_check from pg_policies where schemaname='public' and tablename='new_supplier_ingredients' order by policyname;"

echo "SHADOW RUN COMPLETE (local only)"
