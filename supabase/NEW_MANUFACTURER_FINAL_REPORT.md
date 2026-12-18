# PicklePro Manufacturer Module — Status Report

Live project: `evinazsokefuaxxgrmob` (the only reachable one). Branch `claude/practical-volta-xad15c`.
"Test Result" = automated suites run against the **live** database (inside rolled-back transactions) plus HTTP smoke tests of deployed Edge Functions. No full on-device UI run was possible in this environment, so nothing is marked WORKING on UI evidence alone.

| Feature | Frontend | Backend | Integration | Test Result |
|---|---|---|---|---|
| Dashboard | PARTIALLY WORKING (Home 'Needs Attention' + workflow metrics read `new_manufacturer_dashboard`; legacy analytics service still feeds raw-stock KPIs) | WORKING (`new_manufacturer_dashboard`) | PARTIALLY WORKING (typecheck only; no UI run) | Backend: PASS (mig04 suite 41/41 shadow; 40/41 live, 1 live-data assertion relaxed). UI: NOT TESTED |
| 8-stage workflow | NOT TESTED | PARTIALLY WORKING (stage RPCs exist; no single stage-orchestrator view) | NOT IMPLEMENTED | NOT TESTED |
| Out-of-stock | NOT TESTED | WORKING (inventory derived only from QC-approved stock) | NOT IMPLEMENTED | PASS (mig03/04 suites) |
| Procurement (chat→quote→PO→payment/credit) | NOT TESTED | WORKING for DB; PARTIALLY WORKING for Razorpay (functions deployed, **keys missing**) | PARTIALLY WORKING (`newSupplierPaymentService` routed to `new-b2b-payments`) | Mig01 suite 52/52 live; Razorpay happy path NOT TESTED (no keys) |
| Receiving | PARTIALLY WORKING (screen unchanged; its service now calls `new_receive_material` / `new_po_update_status` and reads `new_purchase_orders`; the old "confirm delivered" button is refused by design) | WORKING (partial delivery, accepted qty only, no auto-RECEIVED) | PARTIALLY WORKING | Mig02 suite 39/39 live; live read queries return OK; screen NOT TESTED |
| Raw inventory | PARTIALLY WORKING (inventory tab + raw screens read `new_raw_material_lots` / ledger) | WORKING (append-only ledger, no negative stock, lot traceability) | PARTIALLY WORKING | Mig02 39/39 live; screen NOT TESTED |
| Recipes | PARTIALLY WORKING (library/details/verification screens read `new_recipes`; Recipe Version UI removed; no recipe *entry form* yet — RPC + `saveRecipeForApproval` exist) | WORKING (manufacturer enters, admin approves, not own; immutable snapshots) | PARTIALLY WORKING (`newRecipeBackendService`, no mock recipes in screens) | Mig03 55/55 live. Recipes for 56 products must be entered by manufacturers (none invented) |
| Production verification | PARTIALLY WORKING (verification screen now calls `new_production_check` + `new_start_production`; server-issued batch code; **not run in a UI**) | WORKING (unique batch id, atomic FIFO consume) | PARTIALLY WORKING | Mig03 55/55 live; screen NOT TESTED |
| Preservation / FIFO | NOT TESTED | WORKING (expired lots skipped, recalled batches excluded; food safety over FIFO) | NOT IMPLEMENTED | Mig03/04 suites |
| QC | PARTIALLY WORKING (screen rewritten: complete production → maturation gate → QC form with scores, pH, jar counts → APPROVED / NEEDS_REVIEW / REJECTED; no direct stock writes, no invented expiry) | WORKING | PARTIALLY WORKING | Mig03 55/55 live; screen NOT TESTED in a UI |
| Finished goods → customer inventory | PARTIALLY WORKING (inventory tab and explore-stock screen count only `new_finished_batch_stock` ELIGIBLE, unexpired) | WORKING (only QC-approved stock; FIFO triggers) | PARTIALLY WORKING (customer E2E scripts still call disabled `new_manufacturer_set_stock`) | Mig03/04 suites; customer cannot read stock tables (HTTP check) |
| Unified chat | PARTIALLY WORKING (all chat screens already wrap one `NewBusinessChatWorkspace`; duplicate localStorage `newManufacturerChatService` deleted; Chat-tab unread badge added) | WORKING (`new_chat_*`, unread counts, read receipts) | PARTIALLY WORKING (service uses direct RLS tables because Edge Function `new-business-chat` does not exist; marks read via `new_chat_mark_read`) | Mig01 52/52 live; UI NOT TESTED |
| Notebook digitization | PARTIALLY WORKING (3 inputs camera/image/PDF; save now stores rows in `new_sales_records` with server-side flagging; clean rows verified, flagged rows go to new verification screen; demo sample ledger never stored; Excel export is the existing client-side service, NOT TESTED) | PARTIALLY WORKING (OCR needs `GEMINI_API_KEY`) | PARTIALLY WORKING | Mig04 suite + `new-notebook-tools` HTTP smoke PASS; OCR and UI NOT TESTED |
| Forecasting | PARTIALLY WORKING (screen now uses only VERIFIED `new_sales_records`, shows per-product readiness / "Insufficient historical data"; engine unchanged) | WORKING for readiness | PARTIALLY WORKING (typecheck only) | Backend PASS in mig04 suite. UI: NOT TESTED |
| MRP | NOT TESTED | WORKING | NOT IMPLEMENTED | PASS in mig04 suite |
| Taste complaint intelligence | NOT TESTED | WORKING (batch-linked, insufficient-data flag) | NOT IMPLEMENTED | PASS in mig04 suite |
| Cost simulator | PARTIALLY WORKING (invented default ingredient prices/expenses removed; new "Cost a real batch" panel uses `new_cost_calculate`; simulator no longer creates batches or changes prices) | WORKING (no invented prices; margin = (SP−COGS)/SP×100) | PARTIALLY WORKING | Mig04 suite PASS; screen NOT TESTED |
| Outlets | NOT TESTED | WORKING (shared FIFO pool, restore on cancel) | NOT IMPLEMENTED | PASS in mig04 suite |
| Purchase orders | NOT TESTED | WORKING | PARTIALLY WORKING | Mig01 52/52 |
| Live delivery | NOT TESTED | PARTIALLY WORKING (status-based only; **no GPS claimed**; no carrier integration) | NOT IMPLEMENTED (`new-deliveries` function does not exist) | NOT TESTED |
| Open requests | PARTIALLY WORKING (screens use real statuses open/offers_received/accepted/closed/cancelled; Accept Offer button) | WORKING (open→offers_received→accepted→PO) | WORKING at API level (service rewritten, localStorage removed) | Mig01 52/52 live + HTTP check with real users: create, supplier visibility, attacker blocked, offer → `offers_received`. Accept→PO via UI NOT TESTED |
| Reports | NOT IMPLEMENTED | NOT IMPLEMENTED (no report/export RPCs beyond the data RPCs) | NOT IMPLEMENTED | NOT TESTED |
| Governance | NOT TESTED | WORKING (no self-approval, document expiry admin-only, alerts) | NOT IMPLEMENTED | PASS in mig03/04 suites |
| Profile / settings | NOT TESTED | PARTIALLY WORKING (existing Phase 1 profile data) | Existing | Phase 1 suites |

## Not done / blockers (stated plainly)
1. **Frontend rewiring is partial.** Done: open requests, recipe library/details, production start, chat unread/read, receiving/raw inventory service, QC screen, finished-stock views, Recipe Version UI removal. Also done: forecast source + Home alerts. Still on legacy services: out-of-stock management, production management list, preservation, MRP, outlets, taste, reports screens; legacy mock `newRecipeService` is kept only because old unit tests import it. No screen was exercised in a running UI.
2. **Missing credentials:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `GEMINI_API_KEY`. Functions return honest 503s; no payment is faked.
3. **`new-razorpay-webhook` B2B branch is committed but not redeployed live.**
4. Edge Functions referenced by the frontend but not existing: `new-procurement`, `new-preservation`, `new-deliveries`, `new-business-chat`, `new-supplier-hub`.
5. `new_manufacturer_set_stock` is intentionally disabled; customer E2E scripts need re-seeding through the QC pipeline.
6. No `pg_cron` job for `new_expire_finished_stock`.
7. `.env.example`, CI and deploy config still point at the unreachable old project (user said "leave it for now").
8. No end-to-end committed-data lifecycle run via HTTP; the lifecycle is covered by four live rolled-back DB suites (01–04) that exercise each hand-off.
9. Security advisors: 13 trigger functions had EXECUTE revoked (migration 05; suite 01 re-run 52/52). Remaining WARNs are pre-existing customer-module SECURITY DEFINER RPCs (intentionally authenticated-callable) and leaked-password protection (dashboard setting).
