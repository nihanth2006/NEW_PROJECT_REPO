# PicklePro — Customer Module: Frontend → Supabase Integration Report

Branch `claude/practical-volta-xad15c` · Supabase project `evinazsokefuaxxgrmob` · date 2026-12-18
Deployment steps: [`NEW_CUSTOMER_MODULE_DEPLOYMENT.md`](NEW_CUSTOMER_MODULE_DEPLOYMENT.md)

## Status table

Statuses follow the allowed set. **Test Status** describes what was run against the live Supabase project.
"API" = live HTTP/RPC tests (`tests/new_customer_e2e.mjs`), "SQL" = `tests/new_customer_rls_tests.sql`, "Browser" =
built web app driven by Playwright (`tests/new_customer_ui_smoke.mjs`).

| Feature | Frontend | Supabase Backend | Integration | Test Status |
|---|---|---|---|---|
| Authentication | WORKING | WORKING | WORKING | WORKING — Phase 1 untouched; all suites log in as fixture users |
| Home | PARTIALLY WORKING | WORKING | PARTIALLY WORKING | NOT TESTED — Home screen not browser-driven; no new loading/error states added (see Remaining issues) |
| Explore | WORKING | WORKING | WORKING | WORKING — Browser: live availability call, catalogue from DB, Storage images |
| Product Details | WORKING | WORKING | PARTIALLY WORKING | NOT TESTED — screen not browser-driven; purchase rules verified via API |
| Cart | WORKING | WORKING | WORKING | WORKING — API+SQL: server repricing (tampered price → 249/520), RLS, validate_cart |
| Wishlist | WORKING | WORKING | WORKING | WORKING — API: persist + RLS |
| Addresses | WORKING | WORKING | WORKING | WORKING — API+SQL: own-only RLS, label CHECK, snapshot copied onto order |
| Checkout | WORKING | WORKING | WORKING | WORKING — API: server totals, idempotency, slot booking, over-stock refusal; 6-parallel-order test: exactly 3/3 jars sold |
| Razorpay | WORKING | PARTIALLY WORKING | NOT TESTED | NOT TESTED — **secrets not configured**; verified the safe failure modes only (503 before any order, forged signatures refused) |
| COD | WORKING | WORKING | WORKING | WORKING — API: placed, stays UNPAID, full lifecycle to DELIVERED |
| Customer Orders | WORKING | WORKING | WORKING | WORKING — API: My Orders, detail, timeline, invoice PDF, policy-checked cancel with reason + stock release |
| Manufacturer Integration | WORKING | WORKING | WORKING | WORKING — API: auto-routing, own-allocation scoping, no customer email, validated transitions, mandatory reasons |
| Order Tracking | WORKING | WORKING | WORKING | WORKING — API: real courier + tracking id + history; no GPS is shown or invented |
| Notifications | WORKING | WORKING | WORKING | WORKING — API: order/cancel/restock/feedback notifications, inbox, mark-read. Push/email: NOT IMPLEMENTED (no infrastructure) |
| Taste Matcher | PARTIALLY WORKING | PARTIALLY WORKING | PARTIALLY WORKING | NOT TESTED — existing deterministic engine + `taste_profile` persistence; no saltiness/oiliness preference |
| Taste Feedback | WORKING | WORKING | WORKING | WORKING — API+SQL+Browser: delivered-only, DB-validated, no duplicates, pseudonymous manufacturer view, read-only for manufacturers |
| Restock Alerts | WORKING | WORKING | WORKING | WORKING — API: subscribe (login required), real stock change → event + notification, unsubscribe |
| Returns | WORKING | WORKING | WORKING | WORKING — API: delivered-only, own-folder image, duplicate → 409, manufacturer review |
| Refunds | WORKING | PARTIALLY WORKING | NOT TESTED | NOT TESTED — needs Razorpay; COD returns correctly create no provider refund |
| Complaints | WORKING | WORKING | WORKING | PARTIALLY WORKING — customer filing + RLS verified; staff handling not tested |
| Customer Support | WORKING | WORKING | WORKING | WORKING — Browser: "Request callback" creates a real `SUP-…` ticket |
| Language Settings | WORKING | WORKING | PARTIALLY WORKING | PARTIALLY WORKING — DB persistence + CHECK verified; restore-on-sign-in added but not browser-tested; new toast strings are English-only |

## 1. Features inspected
All customer screens in `app/customer/*` (tabs Home/Explore/Taste/Profile, product, cart, checkout, payment,
orders, order/[id], tracking, addresses, wishlist, returns, complaints, support, taste-feedback, taste-results,
settings, stock notifications), the manufacturer order and taste-feedback screens, `store/useAppStore.ts`,
`data/repositories/customerSupabaseRepository.ts`, every `services/new*` client that calls Supabase, and the Edge
Function names the frontend already invokes.

## 2. Existing working features (before this phase)
Phase 1 authentication, roles and document verification. The frontend already had complete screens and service
clients for orders, payments, stock, returns and Realtime subscriptions. They pointed at tables and Edge Functions
that did not exist on the live project.

## 3. Broken features and root causes
| Problem | Root cause | Fix |
|---|---|---|
| No catalogue, orders, payments etc. on the live project | Tables, RPCs and Edge Functions that the frontend calls did not exist | Migrations 01–07 + 7 Edge Functions |
| Edge Functions answered "Unable to load products" | Project grants nothing to `service_role` by default | Migration 08 |
| Anonymous catalogue read failed (`permission denied for function is_admin`) | Read policy called `is_admin()`, which Phase 1 revoked from anon | Migration 09: separate anon/authenticated policies |
| Support ticket insert failed | No `USAGE` on the ticket-number sequence | Migration 09 |
| Checkout ignored the chosen delivery window | Window was not passed from checkout to payment | Route param + `deliverySlot`/`addressId` in both payment paths |
| Manufacturer "Reject" always failed | Backend requires a reason (spec) and the screen had no field | One reason input (existing input style) |
| "Courier (Optional)" label wrong | Backend requires a courier to dispatch | Label text → "(Required)" |
| Taste feedback was local-only, with a fake fallback order id and batch code | Mock store action | `services/newTasteFeedbackService.ts` + RPCs; fakes removed |
| Manufacturer taste feedback showed mock data | Read from local store only | Live pseudonymous RPC + Realtime refresh |
| "Request callback (demo)" only showed a toast | Not wired | Inserts a real support ticket |
| Product images used bundled files | Mapper preferred local asset | Prefer the Supabase Storage URL |
| Expired online checkout could reuse a dead idempotency key | Key cached per screen | Reset on `CHECKOUT_EXPIRED` |

## 4. Files modified
`app/customer/checkout.tsx`, `app/customer/payment.tsx`, `app/customer/support.tsx`, `app/customer/taste-feedback.tsx`,
`app/manufacturer/newCustomerOrderDetails.tsx`, `app/manufacturer/taste-complaint-classification.tsx`,
`data/repositories/customerSupabaseRepository.ts`, `lib/i18n.ts`, `store/useAppStore.ts`,
`services/newCustomerOrderService.ts`, `services/newCustomerOrderRules.ts`, `services/newVerificationStatusRules.test.ts`.
No layout, colour, font, animation or navigation changes. The only visible changes:
- one reason input on the manufacturer order screen;
- the courier label text;
- "(demo)" removed from the callback button;
- one empty-state sentence on taste feedback when there is no delivered order.

## 5. New files created
- **Frontend:**
  - `services/newTasteFeedbackService.ts`
  - `services/newSupportTicketService.ts`
  - `services/newCustomerOrderMapper.ts`
- **SQL:** `supabase/new_customer_01…09*.sql`
- **Edge:**
  - `supabase/functions/new-customer-orders/`
  - `new-stock-availability/`
  - `new-customer-returns/`
  - `new-razorpay-webhook/`
  - `create-payment-order/`, `verify-payment/`, `check-payment-status/` (names kept from the frontend; documented exception)
  - `_shared/newEdgeCommon.ts`, `newRazorpay.ts`, `newOrderLoad.ts`, plus generated copies of the rules and mapper
- **Scripts:** `supabase/scripts/new_generate_catalog_seed.mjs`, `new_import_catalog.mjs`, `new_sync_edge_shared.mjs`
- **Tests:** `supabase/tests/new_customer_e2e.mjs`, `new_customer_rls_tests.sql`, `new_customer_concurrency.mjs`, `new_customer_ui_smoke.mjs`, `new_customer_e2e_cleanup.sql`
- **Docs:** `supabase/NEW_CUSTOMER_MODULE_DEPLOYMENT.md`, this report

## 6. Existing Supabase tables reused
- **Phase 1 tables:**
  - `customer_profiles`: added `preferred_language`; reuses `taste_profile`
  - `notifications`: added type, order and event-key columns
  - `platform_user_roles`, `manufacturer_profiles`
  - `customer-uploads` bucket
- **Frontend contract names:** these tables were created on the live project under the exact names and columns the frontend already queries, so no rename was needed:
  - `customer_products`, `categories`, `product_images`
  - `customer_addresses`, `customer_wishlist`, `customer_cart_items`
  - `customer_orders`, `order_items`
  - `customer_returns`, `customer_complaints`

## 7. New tables created
- **Catalogue and inventory:**
  - `new_product_manufacturer_map`, `new_product_inventory`, `new_inventory_movements`
  - `new_combo_offers`, `new_combo_offer_items`, `new_promo_codes`
  - `new_checkout_settings`, `new_customer_admin_audit_logs`
- **Orders and payments:**
  - `new_delivery_slots`, `new_manufacturer_order_fulfillments`, `new_order_status_history`
  - `new_order_invoices`, `new_batch_allocations`
  - `new_payments`, `new_payment_events`, `new_razorpay_webhook_events`, `new_refunds`
- **Feedback and support:**
  - `new_taste_feedback`, `new_taste_feedback_investigations`
  - `new_customer_stock_notifications`, `new_restock_alert_events`
  - `new_support_tickets`

No existing table or customer record was dropped or deleted.

## 8–9. SQL migrations created / executed
Files 01–09 were created, and all were executed on `evinazsokefuaxxgrmob` (11 migration records: 01b and 02c were applied separately live and are folded into files 01/02b). All are additive. The full list is in the deployment guide.

## 10. RLS policies
RLS is enabled on every customer-module table (verified: 19 tables).
- **Customers:** own rows only for addresses, cart, wishlist, orders, items, returns, complaints, tickets, notifications and feedback.
- **Manufacturers:** only their own fulfilments and items. No raw feedback, only the pseudonymous RPC.
- **Anon:** active catalogue and images only.
- **Writes:** order, payment, refund, status and feedback writes are possible only through SECURITY DEFINER RPCs that re-check ownership, prices, stock and transitions. Payment and refund state RPCs are executable by `service_role` only.

## 11. Storage
- **`product-images`:** public read; admin-only write.
- **`customer-uploads`:** private (Phase 1), own folder only. Return images are checked server-side to be in the caller's folder and to exist; customers see them through 1-hour signed URLs.

## 12. Edge Functions
All 8 are ACTIVE (7 customer module + Phase 1 `new-admin-verification`). Each authenticates the caller inside the function; the webhook authenticates by HMAC. Details are in the deployment guide.

## 13. Realtime
- **Publication:** `customer_orders`, `order_items`, `new_manufacturer_order_fulfillments`, `new_order_status_history`, `new_payments`, `new_refunds`, `notifications`, `customer_products`, `customer_returns`, `customer_complaints`, `new_support_tickets`, `new_customer_stock_notifications`, `new_taste_feedback`. All are delivered only for RLS-visible rows.
- **Existing subscriptions:** the frontend already subscribes in orders, order detail, tracking, manufacturer orders and notifications.
- **New subscription:** the manufacturer taste-feedback screen listens to its own TASTE_FEEDBACK notifications and refetches on (re)connect.
- **Not tested:** live delivery of Realtime events was not measured in an automated test.

## 14. Razorpay — NOT TESTED (credentials missing)
The integration is implemented server-side:
- orders are created in paise with the amount checked;
- checkout signature is verified with HMAC and the payment fetched from the provider;
- authorized payments are captured;
- only a **captured** payment marks an order PAID;
- webhooks are HMAC-verified and idempotent per event id;
- refunds are claimed once, de-duplicated with the provider, and recorded only from the provider's result;
- a pg_cron job expires abandoned checkouts.

**Missing:** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plus the webhook registration in the Razorpay dashboard. Until they are set, the app gets a clear 503 and no order is created.

## 15. COD — WORKING
Placed through `new_place_order`. Payment stays UNPAID. Delivery requires a confirmation source.

## 16. Customer–Manufacturer integration — WORKING
- Orders split into per-manufacturer allocations at placement and appear in that manufacturer's dashboard immediately.
- A rejection needs a reason and does not cancel unrelated allocations.
- Every transition is validated and written to status history with actor and time.
- The customer and the manufacturer are notified.

## 17. Taste feedback — WORKING
- **Validation:** DB constraints plus RPC checks for owned + delivered + one per product per order.
- **Classification:** automatic; the manufacturer gets a notification and an analytics feed.
- **Identity:** the customer is shown only as a stable pseudonym.
- **Permissions:** manufacturers update only the investigation, never the feedback.

## 18. End-to-end results (live)
- `new_customer_e2e.mjs`: **94/94 pass**. The first run was 81/94; the failures were fixed (two migration fixes, three test-side value fixes) and the suite rerun.
- `new_customer_concurrency.mjs`: **2/2 pass**. Exactly 3 of 6 parallel orders accepted for 3 jars; the rest got 409. Inventory stayed consistent and reservations were released on cancel.
- `new_customer_ui_smoke.mjs` (built web app + Playwright): **8/8 checks passed across two runs**. Taste-feedback submit passed on the first run, the support toast after a timing fix. The latest run skips the taste submit because no un-reviewed delivered product remains.
- **Local checks:**
  - `tsc --noEmit`: 0 errors.
  - `expo export --platform web`: builds.
  - Unit tests: 41 failures, all pre-existing:
    - `new-stock-availability…bounds cart validation` now passes;
    - `lib/i18n.parity.test.ts` fails identically without these changes (it wasn't in the earlier baseline run);
    - some `newStage3CustomerMigration` assertions expect a different design (finished lots, a literal `duplicate: true`).

## 19. Security results
- **SQL suite:** 46/46 pass. Anon, attacker, customer and manufacturer roles are each blocked from other users' data. Clients cannot insert orders, mark orders PAID, call payment RPCs, change prices or edit feedback. CHECK constraints hold.
- **API suite** additionally verified:
  - cross-user order, cancel, return, payment-status and status-change attempts are refused;
  - foreign image paths are rejected;
  - forged Razorpay signatures and webhooks are rejected;
  - no secret value is in frontend code. The pre-existing `services/newRazorpayHelpers.ts` reads server-side env names, but only tests import it, and Expo bundles `EXPO_PUBLIC_*` variables only.

## 20. Remaining issues
1. **Razorpay secrets and webhook are not configured.** Razorpay payments and refunds are untested live.
2. **No products can be bought yet.** No approved manufacturer is mapped to a product and none has stock, so all 56 show Out of Stock. An admin must map products, and the manufacturer must enter stock.
3. **App env still points at the old project.** `.env.example`, CI and deploy scripts reference the unreachable `wdkfukbblmdvkljkbiad`. The app needs `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` set to `evinazsokefuaxxgrmob` for a real build. I did not change CI or deploy config without your approval.
4. **Home has no new loading/error states.** The store starts with the bundled list of the same 56 varieties until Supabase data arrives. That data is replaced on load, and purchases are always server-validated.
5. **Taste Matcher gaps.** It has no saltiness or oiliness preference (the existing quiz covers heat, tanginess and oil base), and it was not re-tested this phase.
6. **Taste-feedback photos are not uploaded.** The RPC accepts an own-folder `photoPath`, but the screen's photo picker still keeps a local URI.
7. **Customer cancel sends no reason.** The existing UI has no field, so the backend records "Cancelled by customer from My Orders".
8. **Address sync is not atomic.** It rewrites the whole list (delete, then insert): an existing pattern, protected by RLS.
9. **Data issues kept as found:**
   - combo price 749 exceeds the sum of its components (393);
   - support contact details are still marked "(Demo)";
   - catalogue ratings are 0 (no real reviews).
10. **Push and email notifications are not implemented** (no provider configured). In-app notifications work.
11. **Test records remain.** Orders, returns, feedback and tickets created by the tests stay on the fixture accounts `p1test.*@picklepro.test`.
