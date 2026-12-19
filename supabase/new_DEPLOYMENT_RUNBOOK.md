# PicklePro deployment runbook (preparation only; nothing here has been executed)

## 1. Environment variables
Client (public only, set at build): `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (publishable key).
Verified: no tracked file contains a service-role key, Supabase access token or a real Razorpay key (only `rzp_test_*` fixtures inside tests);
no `.env` is tracked; the frontend has no Razorpay secret reference.
Edge Function secrets (dashboard/CLI only): `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `GEMINI_MODEL`
(`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase). Razorpay stays in TEST mode until you approve live keys.

## 2. Edge Function inventory (live, 12 ACTIVE) vs repository
Live: create-payment-order, verify-payment, check-payment-status, new-razorpay-webhook (verify_jwt=false, signature-authenticated),
new-stock-availability, new-customer-orders, new-customer-returns, new-b2b-payments, new-notebook-tools, new-admin-verification,
new-supplier-hub, new-procurement. All other functions have verify_jwt=true. Repository has exactly these 12 directories.
**Deploy pipeline (corrected locally, not run):** `.github/workflows/deploy-supabase-edge-functions.yml` is now manual-only, targets project
`evinazsokefuaxxgrmob`, deploys only the 7 domain functions that exist (JWT verification stays ON), and deploys the 4 payment functions plus the
webhook only when `include_payment_functions=true` (webhook uses `--no-verify-jwt`, matching live). It checks each function exists before deploying.
`scripts/deploy-supabase-edge-functions.sh`, `scripts/new-health-check.sh`, `new-health-monitor.yml` and `.env.example` use the same project ref and lists.
Unverified: a real CI run (needs the `SUPABASE_ACCESS_TOKEN` secret) and that the CLI deploys without a `supabase/config.toml`.
Note: live `new-customer-orders` runs an `index.js` entrypoint; the repo has `index.ts`. Compare before redeploying.

## 3. Migration inventory
Applied live (54 versions, last = `new_stage5_04_revoke_view_privileges`): phase1 ×6, customer ×11, mfg ×11, recipe_master ×16, security_01,
mapping_01, recipe_workflow_01, stage1_01, stage2_01, stage3_01.
Applied live after approval: `new_stage5_01_fk_indexes.sql` (59 indexes; live check: 0 unindexed FKs, 0 invalid indexes).
Pending: `new_stage5_05_revoke_maintain_privilege.sql` (F4; SQL reviewed; TESTED on a temporary PostgreSQL 17.12 project: 119 grants removed, nothing else changed; APPLIED to live); the AMOUNT_MISMATCH audit-row fix (payment work, deferred).
(insert is rolled back by the RAISE in `new_mark_order_paid`).

## 4. Rollback
Per-migration rollback blocks are in the Stage 1, 3 and 5 files. Stage 2 is functions only (drop function). Take a backup/PITR restore point
before each production migration (see section 6). Edge Functions: redeploy the previous version from git.

## 5. Production smoke test (run after any deploy; use a dedicated test customer, then cancel/clean its order)
1. Anonymous: catalog loads 56 products; no private tables readable. 2. Login for each of the five roles lands on its own home.
3. Customer: add to cart, checkout COD; Razorpay TEST order creates and verifies. 4. Manufacturer: sees only own fulfilments.
5. Admin: Business Data Readiness loads 56 products. 6. Analytics screens load per role; CSV downloads. 7. Webhook with a bad signature returns 401.

## 6. Reliability (dashboard-only: cannot be verified from tools)
Confirm daily backups, enable PITR (paid add-on), and enable leaked-password protection (Auth settings). Recovery drill: restore the latest
backup/PITR point into a new project, run `tests/new_phase1_rls_tests.sql`-style checks and the readiness RPC, then compare row counts.

## 7. Monitoring and incident response
Daily: Supabase advisors (security+performance), Edge Function logs for 4xx/5xx, `new_razorpay_webhook_events.processing_error`, refunds in
PENDING/PROCESSING > 24h, orders stuck awaiting_payment. Incident: disable the affected function (redeploy a 503 stub), rotate Razorpay and
Supabase keys, review `new_payment_events` and the admin audit logs, restore from PITR only for data corruption.

**F4 test on PostgreSQL 17.12 (temporary Supabase project, 2026-12-19; migration NOT applied to live).** Branching needs the Pro plan, so with the user's approval a temporary separate project was created, rebuilt as a *skeleton* of the 90 live relations (86 tables + 4 `security_invoker` views, RLS on, one own-row policy and one public-read policy, grants identical to live; NOT the full application schema). Results: BEFORE matched live exactly (MAINTAIN anon 54 / authenticated 65, dangerous 0, authenticated SELECT on 4 views 4, anon SELECT on 7 relations). The migration ran without error. AFTER: MAINTAIN anon 0, authenticated 0, TRUNCATE/REFERENCES/TRIGGER 0, authenticated SELECT on the 4 views 4, anon SELECT on the same 7 relations. Full privilege matrix (90 relations x anon/authenticated x 8 privileges = 1440 cells): exactly 119 cells changed, all MAINTAIN true to false; the 128 other granted cells are identical. Role regression (rolled back): customer, manufacturer, supplier, verification admin, super admin, attacker (all DB role `authenticated`) and anon: own-row read/insert work, inserting for another user denied, other users' rows invisible, public catalog readable, 4 views readable by authenticated and denied to anon, TRUNCATE denied, 0 relations with MAINTAIN. Limits: the five application roles share the DB role `authenticated` and differ only in RLS/function logic, which the migration does not touch; the full-schema RLS equivalence suite was not re-run on PG17. Fixture note: views initially failed only because my own fixture base table had no client grant; granting it in a rolled-back transaction made all five roles read the views.

**F4 APPLIED to live (2026-12-19, after explicit approval).** Post-apply live check: MAINTAIN anon 0, authenticated 0, TRUNCATE/REFERENCES/TRIGGER 0, authenticated SELECT on 4 views 4, anon SELECT relations 7, tables without RLS 0, policies 107, business rows unchanged (56 products, 0 recipes, 15 orders). Live migration count: 55.

## 8. Supplier module migration history
- `new_supplier_01_shipments_invoices_ledger` - APPLIED live 2026-12-19 (shipments + stages, invoices/receipts/receivables, godown ledger/transfers, categories, supplier PO acceptance, godown update RPC, supplier type widening). Rollback: `docs/new_supplier_01_ROLLBACK.sql`.
- `new_supplier_02_listing_privacy_policy.sql` - NOT APPLIED. Narrows `ingredients_market_read` to approved manufacturers; no screen depends on it. Needs separate approval. Old policy for rollback is in the file.
