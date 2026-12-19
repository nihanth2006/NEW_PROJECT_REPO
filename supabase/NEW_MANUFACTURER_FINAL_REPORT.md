# PicklePro Manufacturer Module — Status Report

Live project: `evinazsokefuaxxgrmob` (the only reachable one). Branch `claude/practical-volta-xad15c`.
"Test Result" = automated suites run against the **live** database (inside rolled-back transactions) plus HTTP smoke tests of deployed Edge Functions. No full on-device UI run was possible in this environment, so nothing is marked WORKING on UI evidence alone.

| Feature | Frontend | Backend | Integration | Test Result |
|---|---|---|---|---|
| Dashboard | PARTIALLY WORKING (Home 'Needs Attention' + workflow metrics read `new_manufacturer_dashboard`; legacy analytics service still feeds raw-stock KPIs) | WORKING (`new_manufacturer_dashboard`) | PARTIALLY WORKING (typecheck only; no UI run) | Backend: PASS (mig04 suite 41/41 shadow; 40/41 live, 1 live-data assertion relaxed). UI: NOT TESTED |
| 8-stage workflow | NOT TESTED | PARTIALLY WORKING (stage RPCs exist; no single stage-orchestrator view) | NOT IMPLEMENTED | NOT TESTED |
| Out-of-stock | PARTIALLY WORKING (screen reads real saleable jars from `new_finished_batch_stock`; manual switch calls `new_manufacturer_set_manual_availability`; no local-only success, no direct table writes; 56-product canonical list kept) | WORKING (availability derived only from QC-approved stock) | PARTIALLY WORKING (live HTTP: reads OK; RPC correctly refused for unmapped manufacturer/attacker/customer; successful toggle NOT TESTED live) | Backend PASS (customer suite); UI NOT TESTED. Back-in-stock alerts remain customer-pulled (no push) |
| Procurement (chat→quote→PO→payment/credit) | NOT TESTED | WORKING for DB; PARTIALLY WORKING for Razorpay (functions deployed, **keys missing**) | PARTIALLY WORKING (`newSupplierPaymentService` routed to `new-b2b-payments`) | Mig01 suite 52/52 live; Razorpay happy path NOT TESTED (no keys) |
| Receiving | PARTIALLY WORKING (screen unchanged; its service now calls `new_receive_material` / `new_po_update_status` and reads `new_purchase_orders`; the old "confirm delivered" button is refused by design) | WORKING (partial delivery, accepted qty only, no auto-RECEIVED) | PARTIALLY WORKING | Mig02 suite 39/39 live; live read queries return OK; screen NOT TESTED |
| Raw inventory | PARTIALLY WORKING (inventory tab + raw screens read `new_raw_material_lots` / ledger) | WORKING (append-only ledger, no negative stock, lot traceability) | PARTIALLY WORKING | Mig02 39/39 live; screen NOT TESTED |
| Recipes | PARTIALLY WORKING (library/details/verification read `new_recipes`; new `newRecipeForm` lets the manufacturer enter ingredients per kg, shelf life, maturation and notes, save a draft and submit for admin approval; no version UI) | WORKING (`new_recipe_save/submit/review`; manufacturers cannot approve their own recipe) | PARTIALLY WORKING (live HTTP: unmapped-product and unapproved-user saves refused; a successful live save is NOT TESTED because the live manufacturer fixture has no mapped product) | Backend PASS (mig03 suite 55/55); UI NOT TESTED |
| Production verification | PARTIALLY WORKING (verification screen now calls `new_production_check` + `new_start_production`; server-issued batch code; **not run in a UI**) | WORKING (unique batch id, atomic FIFO consume) | PARTIALLY WORKING | Mig03 55/55 live; screen NOT TESTED |
| Preservation / FIFO | PARTIALLY WORKING (screen rewritten: maturation list, FIFO queue with Next-to-ship, expired/recalled stock excluded, allocation history, recall with required reason; standalone "preservation batches" that bypassed QC were removed) | WORKING (FIFO only among ELIGIBLE, unexpired stock; mig03 suite 55/55) | PARTIALLY WORKING (live HTTP: reads OK, recall refuses unknown batch; recall with real stock NOT TESTED live) | Backend PASS; UI NOT TESTED |
| QC | PARTIALLY WORKING (screen rewritten: complete production → maturation gate → QC form with scores, pH, jar counts → APPROVED / NEEDS_REVIEW / REJECTED; no direct stock writes, no invented expiry) | WORKING | PARTIALLY WORKING | Mig03 55/55 live; screen NOT TESTED in a UI |
| Finished goods → customer inventory | PARTIALLY WORKING (inventory tab and explore-stock screen count only `new_finished_batch_stock` ELIGIBLE, unexpired) | WORKING (only QC-approved stock; FIFO triggers) | PARTIALLY WORKING (customer E2E scripts still call disabled `new_manufacturer_set_stock`) | Mig03/04 suites; customer cannot read stock tables (HTTP check) |
| Unified chat | PARTIALLY WORKING (all chat screens already wrap one `NewBusinessChatWorkspace`; duplicate localStorage `newManufacturerChatService` deleted; Chat-tab unread badge added) | WORKING (`new_chat_*`, unread counts, read receipts) | PARTIALLY WORKING (service uses direct RLS tables because Edge Function `new-business-chat` does not exist; marks read via `new_chat_mark_read`) | Mig01 52/52 live; UI NOT TESTED |
| Notebook digitization | PARTIALLY WORKING (3 inputs camera/image/PDF; save now stores rows in `new_sales_records` with server-side flagging; clean rows verified, flagged rows go to new verification screen; demo sample ledger never stored; Excel export is the existing client-side service, NOT TESTED) | PARTIALLY WORKING (OCR needs `GEMINI_API_KEY`) | PARTIALLY WORKING | Mig04 suite + `new-notebook-tools` HTTP smoke PASS; OCR and UI NOT TESTED |
| Forecasting | PARTIALLY WORKING (screen now uses only VERIFIED `new_sales_records`, shows per-product readiness / "Insufficient historical data"; engine unchanged) | WORKING for readiness | PARTIALLY WORKING (typecheck only) | Backend PASS in mig04 suite. UI: NOT TESTED |
| MRP | PARTIALLY WORKING (new `newMrpPlanner` screen; approved-recipe products only) | WORKING (fixed live: `DELETE requires a WHERE clause` on hosted DB, migration 06) | PARTIALLY WORKING (live HTTP: RPC OK twice in one session, unknown-product path; no material data live) | Backend PASS in mig04 suite; live HTTP smoke PASS; UI NOT TESTED |
| Taste complaint intelligence | PARTIALLY WORKING (batch tab now shows server-computed patterns with "Insufficient data" under 3 samples; hard-coded demo batches and recipe-version text removed; investigation workflow still uses the existing feedback service/store) | WORKING (`new_taste_intelligence`) | PARTIALLY WORKING (live HTTP: manufacturer gets real counts and the insufficient-data message; customer refused) | Backend PASS (mig04 suite); UI NOT TESTED |
| Cost simulator | PARTIALLY WORKING (invented default ingredient prices/expenses removed; new "Cost a real batch" panel uses `new_cost_calculate`; simulator no longer creates batches or changes prices) | WORKING (no invented prices; margin = (SP−COGS)/SP×100) | PARTIALLY WORKING | Mig04 suite PASS; screen NOT TESTED |
| Outlets | PARTIALLY WORKING (outlet list/edit + outlet orders with allocation, dispatch, deliver, cancel rewired; legacy shop-request/invoice/analytics screens untouched) | WORKING (shared FIFO pool, restore on cancel) | PARTIALLY WORKING (live HTTP: save/read OK, other users see none, order with no stock correctly refused) | Backend PASS in mig04 suite; allocation with real stock NOT TESTED live; UI NOT TESTED |
| Purchase orders | NOT TESTED | WORKING | PARTIALLY WORKING | Mig01 52/52 |
| Live delivery | PARTIALLY WORKING (list + details rewritten on `new_purchase_orders`, history and receipts; **no GPS claimed**; nothing invented) | PARTIALLY WORKING (status-based only; no carrier or location integration; the old `new_delivery_*` tables never existed live) | PARTIALLY WORKING (live HTTP: PO, history and receipt reads OK, empty live) | Supplier deliveries tab and details rewired on the same tables (dispatch requires a vehicle/LR/courier reference via `new_po_update_status`); UI NOT TESTED; a real dispatch NOT TESTED live (no live PO) |
| Open requests | PARTIALLY WORKING (screens use real statuses open/offers_received/accepted/closed/cancelled; Accept Offer button) | WORKING (open→offers_received→accepted→PO) | WORKING at API level (service rewritten, localStorage removed) | Mig01 52/52 live + HTTP check with real users: create, supplier visibility, attacker blocked, offer → `offers_received`. Accept→PO via UI NOT TESTED |
| Reports | PARTIALLY WORKING (new `newManufacturerReports` screen with 30/90-day and year presets, CSV share) | WORKING (`new_manufacturer_report`, migration 07; manufacturers only) | PARTIALLY WORKING (live HTTP: manufacturer gets real zeros, customer and anon refused, bad range refused) | Report math with real data NOT TESTED; UI NOT TESTED. Excel/PDF export NOT IMPLEMENTED (CSV share only) |
| Governance | NOT TESTED | WORKING (no self-approval, document expiry admin-only, alerts) | NOT IMPLEMENTED | PASS in mig03/04 suites |
| Profile / settings | NOT TESTED | PARTIALLY WORKING (existing Phase 1 profile data) | Existing | Phase 1 suites |

## Not done / blockers (stated plainly)
1. **Frontend rewiring is partial.** Done: open requests, recipe library/details, production start, chat unread/read, receiving/raw inventory service, QC screen, finished-stock views, Recipe Version UI removal. Also done: forecast source + Home alerts. Also done: MRP planner screen, outlets, outlet orders, out-of-stock management, production batch list (now `new_production_batches`; batch start stays on the verification screen). Also done: preservation/FIFO screen and taste batch insights. Also done: manufacturer delivery screens and new reports screen. Supplier delivery screens also rewired. Still on legacy services: shop-request/invoice/outlet-analytics screens; legacy mock `newRecipeService` is kept only because old unit tests import it. No screen was exercised in a running UI.
2. **Missing credentials:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `GEMINI_API_KEY`. Functions return honest 503s; no payment is faked.
3. **`new-razorpay-webhook` B2B branch is committed but not redeployed live.**
4. Edge Functions referenced by the frontend but not existing: `new-procurement`, `new-preservation`, `new-deliveries`, `new-business-chat`, `new-supplier-hub`.
5. `new_manufacturer_set_stock` is intentionally disabled; customer E2E scripts need re-seeding through the QC pipeline.
6. No `pg_cron` job for `new_expire_finished_stock`.
7. `.env.example`, CI and deploy config still point at the unreachable old project (user said "leave it for now").
8. No end-to-end committed-data lifecycle run via HTTP; the lifecycle is covered by four live rolled-back DB suites (01–04) that exercise each hand-off.
9. Security advisors: 13 trigger functions had EXECUTE revoked (migration 05; suite 01 re-run 52/52). Remaining WARNs are pre-existing customer-module SECURITY DEFINER RPCs (intentionally authenticated-callable) and leaked-password protection (dashboard setting).

## Final test pass (2026-12-19)
| Check | Result |
|---|---|
| TypeScript `tsc --noEmit` | PASS (clean) |
| Unit tests (`services/*.test.ts`, `lib/*.test.ts`) | 198 run, 157 pass, **41 fail**. The same 41 fail as before any manufacturer work started (baseline unchanged after every edit); not fixed in this task |
| Shadow DB suites 01 / 02 / 03 / 04 | 52 / 39 / 55 / **44** pass, 0 fail (suite 04 gained report tests) |
| Live DB suite 04 (rolled back) | **44/44 pass**, including the previously relaxed feedback assertion, MRP, and the new report tests with real data |
| Live DB suites 01–03 | last run 52/52, 39/39, 55/55 (before migrations 06–07; those only touch `new_mrp_plan` and add `new_manufacturer_report`, covered by suite 04) |
| Edge Functions (live HTTP) | `new-notebook-tools`: anon 401; OCR returns honest 503 `OCR_NOT_CONFIGURED`. `new-b2b-payments`: anon 401; Razorpay still unconfigured |
| Security advisors | No new findings. Remaining WARNs: authenticated-callable SECURITY DEFINER RPCs (each checks the caller inside), anon-callable `new_catalog_price` and `new_get_delivery_slots` (customer module, intentional), 3 customer-module functions with a mutable search_path, leaked-password protection off (Auth dashboard setting). INFO: 4 RLS-enabled tables with no policy (server-only) |
| Live HTTP role checks (manufacturer, supplier, customer, attacker, anon) | PASS for outlets, MRP, reports, deliveries, recipes, availability, taste intelligence |
| On-device / browser UI run | **NOT DONE.** Every "Frontend" cell above is therefore at best PARTIALLY WORKING; no screen is marked WORKING |

### What this means
- **Backend (database rules):** the strongest evidence. Procurement, receiving, raw ledger, recipes, production, QC, FIFO, finished stock, notebook/sales verification, forecast readiness, MRP, cost, outlets, reports and governance all pass live suites. Rules proven by tests: no negative stock, no duplicate consumption, only accepted quantity enters stock, QC-approved stock only is sellable, FIFO never overrides expiry/recall, no self-approval, no invented prices/expiry.
- **Integration:** typecheck and live HTTP reads/permission checks only. Writes with real data (a successful live recipe save, dispatch, receiving, outlet allocation through the app) are NOT TESTED through the app.
- **Cannot work until credentials exist:** Razorpay payments (B2B and customer), notebook OCR.
- **Still on legacy services (not rewired):** shop-request / invoice / outlet-dispatch / outlet-analytics screens, BI dashboard, parts of the Home dashboard (raw-stock KPIs).

## Credentials verification (live project `evinazsokefuaxxgrmob`)

Scope: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and GEMINI_API_KEY stored as Edge Function secrets. No webhook was implemented, deployed or modified.

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Razorpay secrets visible to payment functions | PASS | `create-payment-order` passes `requireRazorpay()` (reaches DB validation, returns 400 `22023` with no order created). `verify-payment` passes it (reaches order lookup, returns 404). Neither returned 503 `RAZORPAY_NOT_CONFIGURED`. |
| 2 | GEMINI_API_KEY visible to OCR function | PASS | `new-notebook-tools` `notebook_ocr` no longer returns 503 `OCR_NOT_CONFIGURED`. |
| 3a | Customer Razorpay payment creation | PARTIAL | Checkout reaches the DB and validates input. A real Razorpay order needs a valid delivery address and stock, and live stock is empty, so no order was created. |
| 3b | Customer payment verification, negative path | PASS | Unknown order returns 404 and nothing is marked paid. |
| 3c | Customer payment verification, bad signature | BLOCKED | Needs a real pending order. Signature check is in code (`verifyCheckoutSignature`, returns 400 `SIGNATURE_INVALID`). |
| 3d | Captured-payment success path | BLOCKED | Requires an interactive Razorpay Checkout payment. Cannot be automated here. |
| 3e | B2B payment creation (`new-b2b-payments` `create`) | BLOCKED | No live purchase orders exist. Needs a PO in AWAITING_PAYMENT with a conversation and quotation. |
| 4 | Notebook OCR end to end | PASS (after fix) | First call returned 502 `OCR_PROVIDER_ERROR` path. Gemini answered 404: `gemini-2.0-flash` is retired. Fixed by trying `GEMINI_MODEL` if set, then `gemini-3.8-flash`, then `gemini-2.5-flash`. Re-test returned HTTP 200 with 3 correctly parsed rows from the test ledger. |
| 5 | Missing env-var references | PASS | Code reads only the 5 secret names above plus SUPABASE_* (auto-provided). Names match the stored secrets exactly. |
| 6 | Functions target the correct project | PASS | No hardcoded project ref in `supabase/functions/`. All functions use the project's own `SUPABASE_URL`. |
| 7 | No webhook work | PASS | `new-razorpay-webhook` untouched. |
| 8 | No new backend | PASS | Supabase Edge Functions only. |

Fix applied: `new-notebook-tools` now reports the provider's status and message on failure (API key never logged or returned), uses a model fallback chain, and was redeployed as version 6.

Open items: real Razorpay captured payments (3c, 3d) and B2B PO payments (3e) need a funded test-mode checkout or live test POs, which are not in place.
