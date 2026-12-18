# PicklePro Manufacturer Module — Phase 1 Audit & Implementation Plan

Read-only audit of branch `claude/practical-volta-xad15c` and live Supabase project `evinazsokefuaxxgrmob`
(2026-12-18). No file or database object was changed during the audit.

## 1. Headline findings

1. **The frontend largely exists.** It has 52 manufacturer screens (~26k lines) and the required 5-tab navigation (Home, Workflow, Inventory, Chat, More). There are also 22 supplier screens.
2. **The manufacturer backend does not exist on the live project.**
   - The screens reference about 75 tables, 30 RPCs and 5 Edge Functions from the old, unreachable project.
   - Examples: `production_batches`, `finished_inventory_lots`, `purchase_orders`, `pickle_recipes`, `new_business_messages`, `new_raw_material_ledger`, `new-procurement`, `new-preservation`, `new-notebook-tools`, `new-supplier-hub`.
   - None of these exist live, and **no source for those Edge Functions is in the repository**.
   - So every manufacturer screen either shows local Zustand/mock data or fails its Supabase call.
3. **What *does* exist live:**
   - Phase 1 tables: auth, roles, `manufacturer_profiles`, documents, `supplier_profiles`, verification, notifications.
   - The customer module: catalogue of 56 products, `new_product_inventory` per manufacturer × size, product↔manufacturer mapping, orders split into per-manufacturer fulfilments, `new_batch_allocations`, status history, taste feedback with a pseudonymous manufacturer RPC, restock alerts, returns.
   - The manufacturer customer-order screens, Out-of-Stock and Taste Complaint screens were wired live in the customer phase.
4. **No approved recipe data exists anywhere.**
   - `services/newRecipeService.ts` generates placeholder recipes, e.g. "<Pickle> Core Produce, 12 kg", with fabricated approvers such as "Master Chef K. Narayana" and a uniform 14-day cure and 12-month shelf life.
   - The catalogue has only an ingredient *composition* per product, e.g. "Raw Mango (62%), Sesame Oil (18%), Chilli Powder, Mustard, Salt".
   - **No approved per-kg quantities, maturation durations or shelf-life values exist.** The spec forbids inventing them (see decision D1).
5. **Duplicate chat implementations.**
   - Manufacturer: `(tabs)/newBusinessChat.tsx` (uses `newBusinessChatService`), plus `newManufacturerChatInbox.tsx` and `newManufacturerChatConversation.tsx` (uses `newManufacturerChatService`).
   - Supplier: `newSupplierChatInbox.tsx` (shared service) and `newDirectManufacturerChat.tsx`.
   - They point at different tables (`new_business_messages`, `conversations`/`chat_messages`). The plan is to consolidate on `newBusinessChatService`.
6. **Recipe Version Management is exposed** in More ("Recipe Version History"), in Recipe Details and Recipe Management buttons, and as the `newRecipeVersion` screen. It must be removed from the frontend.
7. **External services not configured:**
   - Razorpay keys (also needed for supplier payments);
   - an OCR provider (the existing code expects server-side Gemini via `GEMINI_API_KEY`).
8. **Pure logic that can be reused:**
   - FIFO rules: `newFifoBatchAllocationRules`
   - procurement chain: `newProcurementChainRules`
   - cost simulator maths: `newCostSimulatorBatch`
   - forecasting: `demandForecastingEngine`
   - notebook PDF rules and Excel export
   - delivery tracking rules
   - supplier hub rules
   - workflow rules

## 2. Screen → data source map (current)

| Area | Screens | Current data |
|---|---|---|
| Home / Workflow / Inventory tabs | `(tabs)/index`, `newWorkflow`, `newInventory` | Old tables (missing) + store mock |
| Out-of-Stock | `newOutStockManagement` | **Live** (`new-stock-availability`) |
| Supplier requests | `newSupplierHub`, `newSupplierIngredientDetails`, `newMyIngredientRequests` | `new-supplier-hub` (missing) |
| Chat | `newBusinessChat` + 2 duplicates; supplier 2 | Old tables (missing) |
| Purchase orders / receiving | `newPurchaseOrders`, `newPurchaseOrderDetails`, `newMaterialReceiving` | Old tables / `new-procurement` (missing) |
| Raw stock | `newRawMaterialInventory` | Old table (missing) |
| Recipes | `newRecipeManagement`, `newRecipeDetails`, `newRecipeVersion` | In-memory placeholder service |
| Production / verification | `newProductionManagement`, `newBatchRecipeVerification`, `newVerifiedBatches`, `newBatchDetails` | Old tables (missing) + in-memory |
| Preservation / FIFO | `newPreservationManagement` | `new-preservation` (missing) |
| QC / finished goods | `newQualityFinishedStock` | Old `finished_inventory_lots` (missing) + live `customer_products` |
| Customer orders / delivery | `newCustomerOrders`, `newCustomerOrderDetails`, `newDeliveries`, `newDeliveryDetails` | **Live** orders; delivery screens read the old `new_delivery_shipments` |
| Notebook | `tools/notebook-digitization` | `new-notebook-tools` (missing) |
| Forecast / MRP | `demand-forecasting`, `newMonthlySalesPlanner` | Store mock |
| Taste intelligence | `taste-complaint-classification` | **Live** |
| Cost simulator | `tools/cost-simulator` | Store mock |
| Outlets | `newPickleOutletSales`, `newRegisteredShops`, `newOutlet*` (6), `newLeftoverStock`, `newIncomingShopRequests` | Store mock |
| Open requests | `newOpenRequests`, `newCreateOpenRequest`, `newOpenRequestDetails` | Old tables (missing) |
| Reports | `newBiDashboard` | Old RPC (missing) + store |
| Governance / profile / settings | `onboarding-status`, `profile`, `settings` | Store; Phase 1 tables exist live |

## 3. Target architecture (Supabase only)

The design reuses live tables wherever they exist and adds `new_mfg_*` tables only for missing concepts. Every write goes through SECURITY DEFINER RPCs that check `auth.uid()`, approval status and ownership, inside one transaction.

- **Procurement (manufacturer ↔ supplier):**
  - `new_supplier_listings`, owned by the supplier;
  - `new_open_requests` + `new_open_request_offers`;
  - unified chat: `new_chat_conversations`, `new_chat_participants`, `new_chat_messages` (types text / image / pdf / quotation / payment / system), and a private `chat-attachments` bucket;
  - `new_quotations` (status history);
  - `new_purchase_orders` + `new_purchase_order_items`;
  - `new_procurement_payments` (Razorpay, verified server-side only);
  - `new_material_receipts`: partial deliveries; only the accepted kg reaches stock.
- **Raw material inventory:**
  - `new_raw_material_lots`: lot = one receipt line, linked to supplier and PO;
  - `new_raw_material_ledger`: append-only; RECEIVED / RESERVED / CONSUMED / ADJUSTED / WASTED / RETURNED;
  - balances are derived from the ledger, with CHECKs plus row locks so stock never goes negative.
- **Recipes:**
  - `new_recipes` (one active approved recipe per product per manufacturer) + `new_recipe_ingredients` (quantity per kg of output);
  - internal `new_recipe_snapshots` frozen onto each batch for audit; **no version UI**.
- **Production:**
  - `new_production_batches` (unique batch code, recipe snapshot, planned/actual/wastage/rejected/accepted kg);
  - `new_batch_lot_consumption`: FIFO by lot receipt date; reserve → consume in one transaction.
- **Maturation and quality:**
  - `new_batch_maturation` (start, required days from the recipe, eligible date, storage location, observations);
  - `new_quality_inspections` (APPROVED / REJECTED / NEEDS_REVIEW; sensory fields).
- **Finished goods:**
  - `new_finished_batch_stock` (batch × size jars, manufacturing date, expiry from the recipe's shelf life);
  - it feeds the **existing** `new_product_inventory` totals that customers buy from. Manual "set jars" is replaced, so only QC-approved batch stock becomes sellable.
- **Customer order batch allocation:** the existing `new_batch_allocations` table gets FIFO over eligible, approved, non-expired batch stock, against the exact order item.
- **Delivery:** reuses fulfilments and status history (live). `IN_TRANSIT` is added as a valid step; there is no GPS.
- **Notebook:**
  - `new_notebook_uploads` (private bucket) + `new_sales_records` (with per-field confidence and a verified flag);
  - Edge Function `new-notebook-tools` does OCR via Gemini;
  - Excel export happens client-side (existing `notebookExcelService`).
- **Forecast / MRP:** SQL views over verified sales + delivered customer orders + outlet sales; MRP comes from recipe ingredients minus available lots.
- **Cost simulator:** `new_batch_cost_calculations` + ingredient lines; prices default from actual PO/receipt prices; a printable statement (PDF).
- **Outlets:** `new_outlets`, `new_outlet_orders` + items, allocated from eligible finished batch stock in the same reservation path, so nothing is double-allocated.
- **Reports:** SQL views and RPCs per manufacturer over the tables above.
- **Governance / profile:** reuses Phase 1 tables (`manufacturer_profiles`, `manufacturer_documents`, audit logs) and adds document expiry dates and an alerts view. Approval stays admin-only.
- **Tenant isolation:**
  - manufacturer rows keyed by `manufacturer_id = auth.uid()`;
  - suppliers see only their own listings, quotations and the POs addressed to them;
  - chat visibility through participants;
  - customers unchanged.

## 4. Phase plan (sequential, committed after each phase)

1. ✅ Audit (this document).
2. Dashboard + navigation: live dashboard RPC, workflow progress, quick access; remove Recipe Version from the frontend.
3. Out-of-Stock ↔ customer restock: largely done in the customer phase; re-test and connect to batch stock.
4. Supplier listings + unified chat: SQL, consolidate the duplicate chat screens, attachments.
5. Quotations, Razorpay procurement payments, purchase orders.
6. Material receiving (partial deliveries, photos, discrepancies).
7. Raw-material lots + ledger.
8. Recipe library for the 56 products (see D1).
9. Production verification + batch creation (reserve/consume).
10. Maturation + FIFO (eligibility rules).
11. Quality control + finished-goods stock → customer inventory.
12. Customer order ↔ batch allocation (FIFO), with batch/expiry on the invoice.
13. Delivery tracking (adds IN_TRANSIT; customer screens stay synced).
14. Notebook digitization + OCR + Excel.
15. Simple forecasting + MRP.
16. Taste complaint intelligence (batch link, trends): extends the live feature.
17. Batch cost simulator + printable statement.
18. Pickle outlets.
19. Reports, governance, profile / settings.
20. Full live E2E (the procurement → production → customer lifecycle), RLS suite, final report.

Each phase follows the same loop: migration → Edge Function/RPC → wire the existing screen (minimal UI change) → live tests → commit and push.

## 5. Decisions needed

- **D1 — Recipe data.** No approved quantities, maturation days or shelf life exist. Without them, MRP, production verification, the maturation eligibility date and expiry dates cannot be computed honestly.
- **D2 — Supplier payment model.** With one platform Razorpay account (test mode), the manufacturer's payment is collected by the platform and recorded against the quotation/PO. Paying the supplier out automatically needs Razorpay Route linked accounts.
- **D3 — Credentials:**
  - Razorpay keys, which are needed for both customer and procurement payments;
  - `GEMINI_API_KEY` for OCR.

  Both go into Supabase Edge Function secrets.

## 6. Scale note
This is roughly 20 phases of schema, Edge Function, wiring and live-test work. It will be delivered phase by phase across several turns, with each phase committed and pushed so progress is never lost.
