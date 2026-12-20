# Supplier Role: browser visual test report (2026-12-19)

Method: Expo web dev server on localhost:3000 against live Supabase (read-only; the supplier test account p1test.supplier signed in). Playwright Chromium, screenshots in the session scratchpad. Widths: desktop 1280x800, tablet 768x1024, mobile 390x844, Android (Pixel 7 emulation). No data was created, changed or deleted.

## Result per screen (mobile 390 wide unless noted)
| Screen | Route | Result |
|---|---|---|
| Home (Supplier Hub) | /supplier | Renders: verified badge, quick actions, hub list, overview tiles. Real data (0 listings). Viewed mobile, desktop and tablet. |
| Orders | /supplier/orders | Renders four tabs with 0 counts and an honest empty state. |
| Deliveries | /supplier/deliveries | Renders honest empty state. |
| More | /supplier/more | Renders 10 entries; "Location not set" shown because no address is saved. Viewed mobile. |
| Invoices & Receivables | /supplier/newSupplierInvoices | Renders summary cards at zero, filters, empty state. Viewed mobile. |
| Quotations | /supplier/newSupplierQuotations | Renders stat tiles and empty state. Viewed mobile. |
| FPO profile | /supplier/newFpoProfile | Renders saved FPO details. |
| Supplier profile | /supplier/newSupplierProfile | Renders APPROVED status and details. |
| Audit logs | /supplier/newSupplierAuditLogs | Renders real audit rows (approval history). |
| Quality documents | /supplier/newSupplierQuality | Renders real uploaded document rows. |
| Settings | /supplier/newSupplierSettings | Renders account details and sign-out. |
| Verification status | /supplier/newVerificationStatus | Renders APPROVED state. |
| Notifications | /shared/notifications | Renders 5 real unread items. |
| Supplier Hub dashboard | /supplier/newSupplierHubDashboard | Renders. |
| Godowns | /supplier/newGodowns | Renders "Supplier Godowns (0)". |
| Add ingredient | /supplier/newAddIngredient | Renders 15-field form. |
| Incoming requests | /supplier/newIncomingRequests | Renders. |
| Business chat inbox | /supplier/newSupplierChatInbox | Renders. |
| Analytics | /supplier/analytics | Renders the period selector and "No supplier activity in this period". |
| Manage delivery / Order detail / Godown detail | /supplier/newManageDelivery, newSupplierOrderDetail, newGodownDetail | Opened without an id, these now show "This record could not be found. Please open it from its list." with Retry. BEFORE the fix they showed a raw database error ("invalid input syntax for type uuid: undefined"). The real detail views could NOT be visually verified because no shipments, purchase orders or godowns exist for this account. |

## Bug found and fixed in this pass
- The three detail screens sent the literal string "undefined" to the database when opened without an id. Fix: `services/newSupplierOpsService.ts` now validates the id as a UUID before any request in `getPurchaseOrder`, `getShipment` and `getGodown`, and returns a plain message. Checks: `npx tsc --noEmit` clean; contract tests 12/12.

## Not verified / open
- Populated states of every detail screen (shipment stages, godown stock, PO timeline, invoice detail): BLOCKED BY BUSINESS DATA. No real supplier shipments, POs or godowns exist yet, and none may be invented.
- Android: emulated with a Pixel 7 viewport in Chromium, not a real Android device or the Expo Go app. Native Android verification is NOT done.
- Legacy hydration calls (retired in this pass): `hydrateB2BState` in `data/repositories/b2bSupabaseRepository.ts` queried 22 tables that do not exist on live. Those 22 queries now send no request and resolve with the same error shape as before, so the store fields stay undefined exactly as before. Measured on the three supplier pages (orders, more, home): 404 responses fell from about 600 to 20.
- Replaced in the follow-up change (see git history): the `procurement_notifications` and `manufacturer_listing_matches` reads and the procurement mark-read writes now make no request (the procurement feed comes from `notifications`, which the screen already loads). The realtime channel now listens to `notifications` (per user) and `new_purchase_orders`; the retired `purchase_orders`, `fpo_request_recipients`, `fpo_quotes` and `procurement_notifications` subscriptions were removed. The FPO directory no longer falls back to legacy tables; it reports an error when both the Edge Function and the RPC fail. The dead store actions `acceptSupplierOrder`, `recordDispatch`, `advanceShipmentStep` and `createManufacturerPO` (no caller in the app; they wrote fabricated records to legacy tables) were removed together with the `upsertSupplierOrder` and `upsertShipment` writes.
- Still referencing missing tables (NOT changed; each needs a replacement with the new_* backend): `supplier_ingredients` upsert (`upsertIngredient`), `quotations` upsert (line ~867), `quality_records` upsert (line ~899), `fpo_request_recipients` (send-to-FPO path, lines ~1863-1894), `fpo_quotes` (lines ~1933, ~2084), and `purchase_orders` reads in `services/newManufacturerAnalyticsService.ts`, `services/newDeliveryTrackingService.ts` and `services/newPurchaseOrderLifecycleService.ts` (the last two are live manufacturer delivery and lifecycle screens, so they will show errors).
- Store mock data: `useAppStore` still initialises `supplierOrders`, `supplierIngredients` and `qualityRecords` from the INITIAL_* mock constants, and hydration keeps them whenever the live table is missing. Legacy manufacturer screens still read some of these fields (e.g. demand-forecasting). Not changed here.
- Payments (Razorpay) remain postponed; no payment screen was tested.
- Visual inspection was of screenshots I reviewed; no automated pixel comparison.
