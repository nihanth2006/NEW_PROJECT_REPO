# PicklePro — Production Readiness Report (Stages 1–5)

Backend is Supabase only (Auth, Postgres + RLS, Storage, Realtime, Edge Functions). Razorpay is in TEST mode. UPDATE: after explicit user approval, `new_stage1_01_preservation_and_delivery_integrity` and `new_stage2_01_analytics` were applied live. Post-apply live checks (rolled back): all four analytics functions return real data for their role; anon, customers, verification admin are denied admin analytics (42501); customer denied manufacturer/supplier analytics; preservation tables have RLS and no client write grants; release gate and append-only triggers exist. Public tables 81→84, notifications unchanged (119, same id hash), 0 batches so 0 preservation rows. The full stage 1/2 SQL suites were NOT run live (they insert fixtures); they passed on the shadow DB.

## 1. Status by stage (labels per project convention)

| Stage | Scope | Label |
|---|---|---|
| 1a | Customer-order delivery workflow (transition matrix, history, notifications, Realtime, RLS) | COMPLETED AND VERIFIED (already live; audited; new immutability trigger proposed) |
| 1b | Preservation / maturation records, observations, completion, QC release gate | DEPLOYED (live smoke-checked; shadow 55/0) |
| 1c | Legacy B2B shipment tables (`new_delivery_shipments`, `new-deliveries`, `new-preservation`) | NOT IMPLEMENTED (legacy design; real flow uses `new_purchase_orders` + `new_po_update_status`; rewiring left out) |
| 2 | Role analytics RPCs (manufacturer, supplier, customer, super admin) | DEPLOYED (live smoke-checked; shadow 29/0) |
| 2 | Supplier, Customer, Super Admin analytics dashboards (KPIs, charts, tables, filters, loading/error/empty/denied states) | IMPLEMENTED (type-checked, unit-tested, live role matrix 32/32; not browser-rendered in this environment) |
| 2 | CSV and XLSX export (web download; native shares CSV only) | IMPLEMENTED and unit-tested (xlsx output verified as a valid workbook zip) |
| 3 | Mapping, recipes, ingredient master, lots/ledger/FIFO, cost, forecast/MRP | COMPLETED AND VERIFIED earlier (live suites 357/0); 30%/40% margin helper added (`newMarginScenarios`, tested) |
| 3 | Real recipe quantities, shelf life, maturation, prices, raw stock | BLOCKED BY BUSINESS DATA (workflows exist; awaiting verified input) |
| 4 | Regression, security, concurrency | See §3 |
| 5 | Audit + docs | This document + `new_EDGE_FUNCTION_READINESS.md`, `new_DEPLOYMENT_PACKAGE.md` |

## 2. Files

Created: `supabase/new_stage1_01_preservation_and_delivery_integrity.sql`, `supabase/new_stage2_01_analytics.sql`, `supabase/tests/new_stage1_tests.sql`, `supabase/tests/new_stage2_tests.sql`, `services/newPreservationRecordService.ts`, `components/manufacturer/newBatchMaturationPanel.tsx`, `services/newAnalyticsService.ts`, `services/newReportExport.ts` (+test), `services/newMarginScenarios.ts` (+test), this report.
Modified: `app/manufacturer/newPreservationManagement.tsx`, `app/manufacturer/newManufacturerReports.tsx`, `supabase/tests/new_mfg_03_production_tests.sql`, `new_mfg_04_insights_tests.sql` (maturation helper so the new release gate does not break them).
Edge Functions: none created or changed in these stages. 12 live, all JWT-verified except `new-razorpay-webhook` (authenticity = HMAC signature).

## 3. Test results

Shadow DB (Postgres 16, all migrations incl. proposed ones): stage1 55/0, stage2 29/0, mfg_03 55/0, mfg_04 44/0, mfg_02 39/0, mapping 46/0, recipe workflow 38/0, recipe master 0 failures. Concurrency (two sessions, two 70 kg requests on a 100 kg listing): exactly one confirmed, reserved 70, available 30; fixtures removed.
Shadow differences that are not regressions: `new_mfg_01` 1 failure (shadow profile business name is "Test FPO Ltd" vs live "Test FPO"); `new_phase1_rls_tests` rows differ because the shadow stubs auth triggers (these suites passed live 357/0).
Live (earlier, rolled back / cleaned): SQL suites 357/0; HTTP 49/49; end-to-end 36/36; payment guard 12/0.
Frontend: `tsc --noEmit` clean. `bun test services/`: 262 pass / 48 fail — the 48 are obsolete legacy-architecture tests (identical count to baseline), not regressions; they should be retired or rewritten.
Payment source review: server-computed amount, Razorpay amount cross-check, checkout HMAC + captured-status + exact-amount check before PAID, webhook HMAC with event-id idempotency, refunds server-only; clients have no EXECUTE on mark-paid/refund RPCs.
NOT re-run live this session: stage 1/2 suites (migrations not applied live), `new_phase1_rls_tests`, `new_customer_rls_tests`.

## 4. Security / advisors (live, read-only)
- RLS-enabled, no-policy (4): `new_payment_events`, `new_promo_codes`, `new_razorpay_webhook_events`, `new_taste_feedback_investigations` — intentional deny-all (service role only).
- 3 functions with mutable search_path (`new_ist_today`, `new_slot_label`, +1) — low risk; fix with `set search_path = ''` in a later migration (not applied).
- 2 anon-executable and 89 authenticated-executable SECURITY DEFINER functions: each derives the caller from `auth.uid()` and checks role internally; client EXECUTE on payment-mutating RPCs verified absent.
- Leaked-password protection: dashboard-only setting, currently OFF — BLOCKED BY EXTERNAL CONFIGURATION (enable in Auth → Passwords).
- No service-role or Razorpay secret in frontend code (checked by `newEdgeFunctionAudit.test.ts`, 7/7).
- Backups/PITR: cannot be verified with available tools; confirm in dashboard.

## 5. Known limitations
Legacy services (`newDeliveryTrackingService`, `newFifoBatchAllocationService`) and fallbacks for `new-bi-analytics`, `new-manufacturer-analytics`, `new-business-chat` point at absent tables/functions. XLSX download works on web only; native devices share CSV. The new dashboards were type-checked and unit-tested but not visually inspected in a browser/device here. `new_get_manufacturer_analytics_snapshot` RPC missing.

## 6. Business data still required (never fabricated)
Verified recipe quantities per product; shelf-life and maturation days; preservation requirements; supplier prices and raw-material stock/lots; packaging/labour costs; manufacturer–product assignments.

## 7. Live deployment plan (requires explicit approval; nothing applied)
1. Apply `new_stage1_01_preservation_and_delivery_integrity.sql` (additive; backfills one preservation row per open batch — live has 0 batches).
2. Apply `new_stage2_01_analytics.sql` (functions only, no data change).
3. Run `supabase/tests/new_stage1_tests.sql` and `new_stage2_tests.sql` live inside rolled-back transactions; confirm baseline hashes (81 tables → 85 after step 1; notifications 119 unchanged).
4. Ship the frontend build. Rollback blocks are included as comments at the end of both migrations.
5. Enable leaked-password protection; confirm PITR backups.

## 8. Production-readiness assessment
Backend core (auth, customer orders, payments in test mode, procurement, production, QC) is verified live. NOT yet production-ready for go-live until: Stage 1/2 migrations are applied and live-tested, real business data is entered and verified, leaked-password protection and backups are confirmed, Razorpay live keys/webhook are deliberately configured, and the three unmounted analytics screens plus obsolete tests are resolved.

## 9. Analytics dashboards (added after live migration)
Screens: `app/supplier/analytics.tsx` (replaced hard-coded sample numbers with real data), `app/customer/newCustomerAnalytics.tsx`, `app/manufacturer/newAdminAnalytics.tsx` (Super Admin only; linked from the admin menu), manufacturer reports kept unchanged. Shared UI: `components/analytics/newAnalyticsDashboard.tsx`; pure logic: `services/newAnalyticsViewModels.ts`, `newAnalyticsAccess.ts`, `newReportExport.ts`, `newReportDownload.ts`. No new tables, functions or migrations.
Tests: `services/newAnalyticsViewModels.test.ts` (6) and `newReportExport.test.ts` (8) pass; `bun test services/` 268 pass / 48 obsolete-legacy fail (unchanged). Live read-only role matrix (`supabase/tests/new_analytics_role_matrix.ts`): 8 identities x 4 functions = 32/32 as expected — customer-only data for customers, supplier only for approved supplier, manufacturer only for approved manufacturer, platform only for super admin; verification admin, attacker, unapproved supplier and anonymous refused where required; attacker sees 0 orders while the customer sees their own 15. Shadow: stage1 55/0, stage2 29/0, mfg_02 39/0, mfg_03 55/0, mfg_04 44/0 (one run showed a stale shadow document row left by an earlier non-transactional suite; removed, not a product defect).

## Stage 3 migration: applied live
`new_stage3_01_business_data_setup` was applied live after the user's approval and verified (14/14 rolled-back live checks; readiness screen loads 56 of 56 products). No business data was entered. Production, MRP and finished-stock release remain locked until verified data is supplied.

## Stage 5 database hardening: applied live (non-payment)
Applied after explicit approval and verified against live Supabase: `new_stage5_01_fk_indexes` (59 FK indexes), `new_stage5_02_rls_initplan` (22 policies, behaviour identical), `new_stage5_03_revoke_dangerous_table_privileges` (TRUNCATE/REFERENCES/TRIGGER from anon/authenticated on 53 tables) and `new_stage5_04_revoke_view_privileges` (same, 4 views). Live migrations: 54. Post-apply check: 0 dangerous grants in `public`, 107 policies unchanged, view definitions/columns/business row counts unchanged, role matrix (customer, manufacturer, supplier, verification admin, super admin, anonymous) as designed. Pending/not changed: MAINTAIN grants (F4), user hard-delete policy (F2), CORS allowlist (F3), dashboard settings, business data, payments.

## Supplier module migration 1: applied live (non-payment), 2026-12-19
`new_supplier_01_shipments_invoices_ledger` applied to live after the user's explicit approval (live migration count 54 -> 55). Content matched commit a324f6a (sha256 2fc2150d...); the live copy omits comments only.
Pre-checks: no name collisions; dependencies present (`new_po_update_status`, `new_notify`, internal-mode helpers, `new_mfg_touch_updated_at`, `new_supplier_payment_history` columns); live had 0 listings, 0 POs, 0 godowns, 0 payment-history rows.
Verified after apply: 6 tables with RLS, 3 views `security_invoker`, 11 functions (10 SECURITY DEFINER with `search_path=''`), 3 triggers, private bucket `new-shipment-proofs`, 7 public policies + 2 storage policies (public policies 107 -> 114), 14 seeded categories, supplier-type constraint widened. Anon has no privilege on any new relation or RPC; authenticated has SELECT only (plus admin-gated writes on categories). `ingredients_market_read` is unchanged (old definition still live). Payment functions, payment table columns and payment policies have identical fingerprints before and after (md5 97d1555f..., 0e79bc11..., 0070ca83...). No Edge Function was deployed. No business rows were inserted: new tables hold 0 rows; the 14 category rows are reference data seeded by the migration.
Live role tests (single statement that ends with a deliberate exception, so everything rolled back; residue check afterwards found none of the fixtures): 56 checks, 55 pass, 1 expected fail. The one fail is "supplier B sees none of supplier A's listings" because `new_supplier_02_listing_privacy_policy.sql` has NOT been applied. Covered: open request -> offer -> PO -> credit -> supplier accept -> two shipments through all stages -> receiving -> stock -> close -> invoice -> receipts, plus customer, unapproved account, second supplier, manufacturer, verification admin and super admin access. Security advisor: 7 new "authenticated SECURITY DEFINER function" notes for the new RPCs, the same intentional class as the existing RPCs (each enforces auth.uid and approval inside); no new findings on the new tables or views.
Not applied: `new_supplier_02_listing_privacy_policy.sql`. Rollback: `docs/new_supplier_01_ROLLBACK.sql` (aborts if any new table holds data).
Frontend: type-checked and unit/contract tested; browser and mobile rendering verification is a separate pending step.
