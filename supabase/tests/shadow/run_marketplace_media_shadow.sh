#!/usr/bin/env bash
# Local shadow run for supabase/new_supplier_03_marketplace_media_bucket.sql. Never touches live.
set -euo pipefail
ROOT="/home/user/NEW_PROJECT_REPO/supabase"
SHADOW_DB="shadow_media"
PSQL=(runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1)

service postgresql start >/dev/null 2>&1 || true
"${PSQL[@]}" -d postgres -c "drop database if exists ${SHADOW_DB};" >/dev/null
"${PSQL[@]}" -d postgres -c "create database ${SHADOW_DB};" >/dev/null

"${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/tests/shadow/new_supplier_privacy_harness.sql"
"${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/tests/shadow/new_supplier_privacy_fixtures.sql"
"${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/tests/shadow/new_supplier_storage_stub.sql"
echo "== apply migration (1st)"; "${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/new_supplier_03_marketplace_media_bucket.sql"
echo "== apply migration (2nd, idempotency)"; "${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/new_supplier_03_marketplace_media_bucket.sql"
echo "== media policy tests"; "${PSQL[@]}" -d "$SHADOW_DB" -f "$ROOT/tests/shadow/new_supplier_media_storage_test.sql"
echo "== SHADOW MEDIA RUN OK"
