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
**Deploy-pipeline defects (CI is protected; not changed):** `.github/workflows/deploy-supabase-edge-functions.yml` lists 11 functions that
do not exist (get-b2b-payment-data, create-b2b-payment-request, get-b2b-checkout-config, verify-b2b-payment, cancel-b2b-payment-request,
mark-b2b-payment-failed, new-deliveries, new-preservation, new-manufacturer-analytics, new-business-chat, new-bi-analytics), so that
workflow would fail; it also deploys without `--no-verify-jwt`, which would turn JWT checking ON for `new-razorpay-webhook` and make Razorpay
callbacks fail with 401. It, `.env.example`, `scripts/*` and several docs point to project ref `wdkfukbblmdvkljkbiad`, not the live
`evinazsokefuaxxgrmob`. Fix these before using CI to deploy. Deploy manually with the CLI until then.

## 3. Migration inventory
Applied live (51 versions, last = `new_stage5_01_fk_indexes`): phase1 ×6, customer ×11, mfg ×11, recipe_master ×16, security_01,
mapping_01, recipe_workflow_01, stage1_01, stage2_01, stage3_01.
Applied live after approval: `new_stage5_01_fk_indexes.sql` (59 indexes; live check: 0 unindexed FKs, 0 invalid indexes).
Not yet written, needs a decision: rewriting 22 RLS policies to `(select auth.uid())` (advisor WARN), and the AMOUNT_MISMATCH audit-row fix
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
