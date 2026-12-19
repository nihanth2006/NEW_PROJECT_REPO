# PicklePro — consolidated report (Stages 3, 4, 5)
Date: 2026-12-19 · Branch `claude/practical-volta-xad15c` · Live project `evinazsokefuaxxgrmob`.
Overall: **NOT READY FOR PRODUCTION LAUNCH.** Code and database workflows are in place and tested, but the verified business data does not
exist yet, and several dashboard/CI items need you. Nothing in this run changed live Supabase.

## 1. Stage 3 — real business data
| Item | Status |
|---|---|
| 56-product readiness view (10 checks per product, missing-field list, per-product readiness; never ready until every check passes) | VERIFIED AGAINST LIVE SUPABASE (56 products, 0 ready, read-only/rolled back) + TESTED IN SHADOW DATABASE (49/49) |
| Recipe templates, ingredient verification, versions, audit, authorized approval (no auto-conversion) | TESTED IN SHADOW DATABASE (recipe master 34/0, recipe workflow 38/0) · live: 56 templates all DRAFT |
| Shelf-life / maturation entry with evidence and reviewer | IMPLEMENTED, TESTED IN SHADOW DATABASE · values BLOCKED BY BUSINESS DATA (0 of 56) |
| Manufacturer mapping to approved manufacturers only, audited | TESTED IN SHADOW DATABASE (46/0) · assignments BLOCKED BY BUSINESS DATA (0 mapped) |
| Opening stock, packaging and labour cost entry with approval | VERIFIED AGAINST LIVE SUPABASE (access and validation, nothing written) · data BLOCKED BY BUSINESS DATA |
| Supplier prices / quotations | existing workflows (TESTED IN SHADOW DATABASE) · prices BLOCKED BY BUSINESS DATA |
| Safety stock | existing MRP policies 0/10/15/20% reused; **no quantity is assumed**. NOT IMPLEMENTED: an explicit "configured vs business-approved" flag/approval for the chosen percentage. Needs your policy decision first. |
Missing-data report: `new_BUSINESS_DATA_CHECKLIST_56_PRODUCTS.md` + `new_business_data_input_template.csv` (per product) and the live readiness screen.

## 2. Stage 4 — role testing
| Area | Evidence | Status |
|---|---|---|
| RLS/role suites (customer 46, mfg_02 39, mfg_03 55, mfg_04 44, mapping 46, stage1 55, stage2 29, stage3 49, payment 27) | re-run today in shadow | TESTED IN SHADOW DATABASE — 0 failures except 1 fixture artifact in customer RLS (below) |
| Analytics role matrix (5 roles + attacker, cross-user isolation) | 32/32 | VERIFIED AGAINST LIVE SUPABASE (read-only) |
| Browser: analytics, readiness, cost screens, role redirects, 390/360 px, CSV/XLSX | Playwright headless Chromium | TESTED LOCALLY (readiness screen also loaded against live). Android: NOT TESTED (no emulator) |
| Cross-customer/manufacturer/supplier isolation, anon, escalation, direct writes, analytics access | included in the suites above | TESTED IN SHADOW DATABASE |
| Payment manipulation (client cannot set PAID, wrong amounts refused, duplicate capture idempotent, late capture → refund, FAILED/AUTHORIZED never PAID, duplicate webhook id blocked) | `tests/new_stage4_payment_tests.sql` 27/27 | TESTED IN SHADOW DATABASE |
| Chained critical journey (order → … → taste complaint) as ONE run | **not run.** Each link is covered by separate suites (order/fulfilment, procurement, receiving, production+QC, preservation+release, delivery, complaint); production cannot run live because no recipe is approved. | PARTIALLY COMPLETED |
| Customer registration/checkout/Razorpay popup, supplier/manufacturer UI journeys, chat, notebook OCR in a browser | not re-run in this pass | NOT TESTED in this pass (earlier customer E2E scripts exist) |
Customer RLS suite "language constrained" shows 1 failure: the shadow DB has no customer profile row, so the UPDATE touched 0 rows; the CHECK constraint exists on live (`customer_profiles_preferred_language_check`). Fixture artifact, not a product bug.

## 3. Stage 5 — security and readiness
Live checks (read-only SQL + advisors): 86 public tables, all with RLS; 0 invalid constraints; 0 non-SELECT policies using `true`; every SECURITY DEFINER
function has a fixed `search_path`; SECURITY DEFINER functions executable by anon: `new_catalog_price`, `new_get_delivery_slots` (public catalog reads, intended);
6 public-read `SELECT true` policies on catalog/config tables (intended). No secrets in tracked files; frontend has no Razorpay secret.
Razorpay (code review + shadow tests): server-side order creation; checkout signature HMAC verified with constant-time compare AND payment fetched from Razorpay;
PAID only for provider-`captured` with exact amount (SQL re-checks amount against order and payment); webhook HMAC-verified on raw body, idempotent by event id;
B2B payments need exact captured amount. Live provider calls and real signatures were NOT exercised (no Razorpay secrets in this session) — Test-mode live run is PENDING USER APPROVAL.
Performance advisor: 59 unindexed FKs → fixed by `new_stage5_01_fk_indexes` (applied live); 22 `auth_rls_initplan` warnings, 4 multiple-permissive-policy warnings, 16 unused indexes (leave; tables empty/new) — NOT IMPLEMENTED.
Findings: (a) `new_mark_order_paid` loses its AMOUNT_MISMATCH audit row because the RAISE rolls it back (refusal is safe); (b) CI deploy workflow lists 11 non-existent functions and would turn JWT on for the webhook; (c) CI/`.env.example`/scripts reference project ref `wdkfukbblmdvkljkbiad`, not the live project.
Backups / PITR / leaked-password protection: BLOCKED BY EXTERNAL CONFIGURATION (dashboard only; not verifiable here). Recovery procedure written, NOT drilled.
Legacy tests: 48 analysed in `new_LEGACY_TEST_DISPOSITION.md` (none deleted; 38 retire, 10 rewrite — awaiting your approval).
Static checks: `tsc --noEmit` clean at last run; `bun test services/` 274 pass / 48 known legacy fail.
Runbook: `new_DEPLOYMENT_RUNBOOK.md` (env vars, function and migration inventory, rollback, smoke test, monitoring).

## 4. Migrations
Applied live (51): all through `new_stage5_01_fk_indexes` (each after your approval; indexes VERIFIED AGAINST LIVE SUPABASE: 59 valid, 0 unindexed FKs). Pending: none.
## 5. Edge Functions
12 deployed and ACTIVE, matching the 12 in the repo. None deployed or changed this run. No pending function changes.
## 6. Frontend
Verified in headless browser: analytics dashboards (4), readiness, cost inputs, role redirects, responsive. Android and a full manual run of every legacy screen: pending.
## 7. Failed tests / unresolved
48 legacy (disposition above); customer-RLS fixture artifact; items in section 3 findings.
## 8. Missing business information
Per product (56): validated shelf life + maturation with evidence, approved recipe quantities and units, assigned approved manufacturer, ingredient prices,
opening stock, packaging cost, labour cost; plus the safety-stock policy. See the checklist and CSV.
## 9. Dashboard settings for you
Auth → enable leaked-password protection; Database → confirm daily backups and enable PITR; Edge Functions → set Razorpay and Gemini secrets; confirm Razorpay webhook URL/secret (Test mode).
## 10. Steps before launch
1. Supply the business data and enter it through the screens (Super Admin / manufacturers). 2. Approve/apply `new_stage5_01_fk_indexes.sql`.
3. Decide safety-stock policy and the RLS initplan rewrite. 4. Fix the CI workflow list/project ref/`--no-verify-jwt`, or deploy by CLI. 5. Dashboard settings above.
6. Run a Razorpay TEST-mode end-to-end with real signatures. 7. Run the chained journey with approved data. 8. Android pass. 9. Recovery drill. 10. Switch to live Razorpay keys only after your sign-off.

## Stage 5 database hardening: applied live (non-payment)
Applied after explicit approval and verified against live Supabase: `new_stage5_01_fk_indexes` (59 FK indexes), `new_stage5_02_rls_initplan` (22 policies, behaviour identical), `new_stage5_03_revoke_dangerous_table_privileges` (TRUNCATE/REFERENCES/TRIGGER from anon/authenticated on 53 tables) and `new_stage5_04_revoke_view_privileges` (same, 4 views). Live migrations: 54. Post-apply check: 0 dangerous grants in `public`, 107 policies unchanged, view definitions/columns/business row counts unchanged, role matrix (customer, manufacturer, supplier, verification admin, super admin, anonymous) as designed. Pending/not changed: MAINTAIN grants (F4), user hard-delete policy (F2), CORS allowlist (F3), dashboard settings, business data, payments.
