# PicklePro Supplier Module - Phase 1 Audit (read-only, 2026-12-19)

Scope: repo + live Supabase (`evinazsokefuaxxgrmob`), read-only. Nothing changed, nothing deployed.

## 1. What already exists (reuse, do not rebuild)
**Backend (live, RLS on):** `supplier_profiles`(2 rows), `supplier_documents`(5), `supplier_audit_logs`(15), `new_supplier_godowns`, `new_supplier_ingredients` (available/reserved/sold qty, price, godown, images, stock_status), `new_ingredient_stock_logs`, `new_open_requests` + `new_open_request_offers`, `new_manufacturer_requirements`, ONE chat system (`new_business_conversations`, `new_business_messages`, `new_business_chat_quotations`, storage bucket policies `new_biz_chat_*`), `new_purchase_orders` + `new_purchase_order_history`, `new_supplier_payment_requests/history` (payments on hold), `notifications`, `new_admin_action_audit_logs`.
RPCs: `submit_supplier_application`, `admin_review_supplier_application`, `admin_set_supplier_document_status`, `is_approved_supplier`, `new_adjust_ingredient_stock`, `new_delete_supplier_ingredient`, `new_confirm_requirement_and_reserve_stock`, `new_accept_open_request_offer`, `new_po_from_quotation`, `new_po_update_status`, `new_po_grant_credit`, `new_supplier_analytics`, `new_supplier_directory`, `new_chat_mark_read`.
Edge Functions: `new-supplier-hub`, `new-procurement` (JWT on). Payment functions exist but are out of scope for now.
**Frontend:** 4 bottom tabs already (Home/Orders/Deliveries/More). Backend-wired screens: `newSupplierHubDashboard`, `newAddIngredient`, `newGodowns`, `newIncomingRequests`, `newSupplierChatInbox`, `newDeliveryDetails`, `newVerificationStatus`; services `newSupplierHubService`, `newBusinessChatService`, `newPurchaseOrderLifecycleService`. Manufacturer side: `newSupplierHub`, `newPurchaseOrders`, `newMaterialReceiving`, `newBusinessChat`.
Live data: 0 godowns, 0 ingredients, 0 quotations, 0 conversations, 0 POs (feature tables are empty; earlier stages tested them in shadow/rolled-back live tests).

## 2. Gaps against the spec (root causes)
| # | Gap | Evidence |
|---|---|---|
| G1 | **Mock data shown to suppliers.** Orders tab falls back to `INITIAL_SUPPLIER_ORDERS` (data/mock/pickleData.ts) when live orders are empty. Violates "no mock production data". | app/supplier/(tabs)/orders.tsx |
| G2 | Legacy supplier screens read only the local zustand store, not Supabase: `(tabs)/index.tsx`, `(tabs)/more.tsx`, `invoices.tsx`, `analytics.tsx`, `profile.tsx`, `quotations.tsx`, `order/[id].tsx`, `dispatch/[id].tsx`, `quality*.tsx`, `incoming-requests.tsx`. | grep of useAppStore vs services |
| G3 | PO status model has no supplier **PREPARING** stage or sequential delivery stages (7 stages in spec); only CONFIRMED/DISPATCHED/RECEIVED. No **shipment table**, status history, transporter/vehicle/tracking, proof-of-dispatch/delivery. | new_purchase_orders check constraint |
| G4 | No **supplier invoice / receivable** tables (`new_order_invoices` is customer-side, 4 cols). | live table list |
| G5 | No godown-level **stock ledger / transfer**; ingredient listing carries godown name text plus godown_id; godown delete protection and godown-wise views unverified. | schema |
| G6 | Ingredient categories are hardcoded in `newSupplierHubRules.ts`; spec wants admin-manageable categories (optional "where appropriate"). Spec categories (Fruits, Vegetables, Meat and Poultry, Oils and Mediums, Spices, Chillies, Salt and Preservatives, Other) need mapping check. | rules file |
| G7 | No FPO profile / documents-history screen and no supplier audit-log screen in More. | more.tsx |
| G8 | Supplier analytics RPC exists; the analytics screen uses the store. | analytics.tsx |
| G9 | **Payments (Razorpay) are on hold** by your earlier instruction; this prompt lists Razorpay in Phase 10 and chat payment cards. Not touched until you confirm payments are back in scope. | scope |

## 3. Plan
Phase order from the spec, local/shadow first. Priority: G1+G2 (remove mock fallback, wire screens), G3 (shipment/stages migration), G4 (invoices/receivables), G5, G6, G7/G8; then end-to-end tests in a rolled-back live transaction. Every new live migration or Edge Function deploy waits for your explicit approval. Phase 10 waits for the payment decision.

## Status after implementation (non-payment phases)

- Migration `supabase/new_supplier_01_shipments_invoices_ledger.sql`: APPLIED TO LIVE 2026-12-19 (after approval; verified, see supabase/new_PRODUCTION_READINESS_REPORT.md). The listing-privacy policy is split into `new_supplier_02_listing_privacy_policy.sql` and is NOT applied. Section 10 narrows the existing policy `ingredients_market_read` so suppliers can read only their own listings (manufacturers keep marketplace read); this changes an existing policy and needs explicit approval.
- Shadow tests: `new_supplier_01_tests.sql` 78/78, `new_supplier_02_e2e_tests.sql` 47/47 (open request -> offer -> PO -> credit terms -> supplier accept -> two partial shipments through all stages -> manufacturer receiving -> stock -> close -> invoice -> receipts, plus cross-supplier/customer/manufacturer isolation).
- Known existing rule: a PO with rejected units stays PARTIALLY_RECEIVED (accepted < ordered) until the manufacturer closes it.
- Not covered: payments (postponed), Support screen (no contact details supplied), Realtime wiring, visual rendering of the screens (only type-checked and unit/contract tested).
- Out of scope, flagged: `app/manufacturer/demand-forecasting.tsx` reads mock store `supplierOrders`; `godowns_mfg_read` lets approved manufacturers read all active godowns.
