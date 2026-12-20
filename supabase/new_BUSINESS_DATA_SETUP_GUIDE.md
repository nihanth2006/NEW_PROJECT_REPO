# PicklePro — Stage 3: Real Business Data Setup (status and required inputs)

Rule: nothing below is invented. Every item that needs a real business value stays NULL / DRAFT / PENDING_VALIDATION until a person supplies and approves it through the existing screens. No migration or production data was changed to produce this document (live counts were read-only queries on 2026-12-19).

## Live state (read-only)
| Area | Live now | Needs |
|---|---|---|
| Products / categories | 56 / 8 (exact names and category ids preserved) | — |
| Recipe templates | 56, all DRAFT; shelf life and maturation PENDING_VALIDATION; 0 with shelf-life days; 338 template ingredient rows | Verified process, yields, shelf life, maturation per product |
| Ingredient master | 71 ingredients | Confirm units; add any missing items |
| Product → manufacturer mapping | 0 of 56 mapped | Real approved manufacturer(s) chosen by Super Admin |
| Manufacturer recipes | 0 | Created from verified templates by the manufacturer, then admin-approved |
| Supplier listings / raw lots | 0 / 0 | Real suppliers publishing stock; real receipts with prices |
| Cost statements | 0 | Completed batches with priced lots |
| Production batches | 0 | Approved recipes + real production |
Only test identities exist for manufacturer/supplier ("Test Pickles Pvt", "Test FPO"); they must not be assigned production products.

## Order of work and who does it
1. **Verify templates (Super Admin).** Screen: Recipe Review & Validation (`/manufacturer/newAdminRecipeReview`). For each of the 56 products supply: validated shelf-life days and maturation days with evidence, process notes, yield information. Status moves DRAFT → verified; shelf life must be validated, never defaulted.
2. **Confirm ingredient master (Super Admin / manufacturer).** Check the 71 ingredients and units against the 338 template lines; add missing ingredients through the existing ingredient workflow.
3. **Map products to real manufacturers (Super Admin).** Screen: Product Assignments (`/manufacturer/newAdminProductMapping`). Assign, reassign or remove; history is recorded and unsafe reassignment is blocked. The customer-facing maker field is not touched. Supply: which approved manufacturer makes which products.
4. **Manufacturer creates recipes from verified templates.** Screen: Recipe Management (`/manufacturer/newRecipeManagement`). Quantities come from the verified template; the manufacturer submits, the admin approves; approved versions are immutable snapshots.
5. **Suppliers publish stock; manufacturer orders and receives.** Procurement and receiving screens already enforce server-side reservation, receipts with accepted/rejected quantities, lots and ledger (FIFO). Supply: real supplier prices and lot details at receipt.
6. **Production → maturation → QC.** Batches use the approved recipe snapshot; maturation observations and completion are required before QC approval releases finished stock (Stage 1 gate).
7. **Cost simulator.** Needs priced lots plus real packaging, labour and other costs; missing prices show "PRICE DATA MISSING" and no margin is computed. 30%/40% scenarios are computed only from a complete cost.
8. **Forecast / MRP.** Uses the existing logic (3+ months OLS blended with WMA; 2 months damped WMA; 1 month baseline; 0 months insufficient data) with safety stock 0/10/15/20%. It refuses recommendations from unverified recipes or missing stock; it will produce output only after steps 1–5 have real data.

## Information the business must provide (checklist)
- [ ] Per product (56): shelf-life days + evidence, maturation days + evidence, process notes, yield, packaging/storage and food-safety notes.
- [ ] Which real, approved manufacturer produces each product (and any reassignment rules).
- [ ] Real ingredient units/specs where the 71-item master is uncertain.
- [ ] Real supplier onboarding (verification documents) and their price lists.
- [ ] Packaging, labour and overhead cost figures per product/size.
- [ ] Safety-stock policy choice (0/10/15/20%) per product group.
- [ ] Opening raw-material stock, only from counted physical stock, entered as receipts/adjustments with a reason (audited).

## Status label
BLOCKED BY BUSINESS DATA. Workflows, authorization, audit and immutability are implemented and tested; the data entry itself is awaiting verified business input.

## Update — setup workflow built (migration APPLIED live after user approval)
`supabase/new_stage3_01_business_data_setup.sql` adds (shadow-tested 49/0, `supabase/tests/new_stage3_tests.sql`):
- `new_admin_product_readiness()` — admin-only, read-only: all 56 products with 10 readiness checks, missing list, completion %, awaiting-approval counts. Unvalidated values stay NULL/PENDING_VALIDATION.
- `new_product_cost_inputs` + append-only history, `new_cost_input_save` (admin or the approved manufacturer the product is assigned to; actual amount > 0 and evidence required; versioned, never edited in place) and `new_cost_input_review` (Super Admin only; cannot approve own entry; reject needs a reason).
- `new_raw_opening_stock` — approved manufacturers only; counted quantity + count evidence required; unit cost optional (NULL = price missing); expired stock refused; posts a ledger RECEIVED entry.
Existing validation (`new_admin_template_set_validation`), Super Admin-only mapping to APPROVED manufacturers only (`new_admin_assign_product`), supplier price entry (`price_per_kg` NULL or > 0) are reused unchanged. Existing gates are untouched and re-tested: no production without an APPROVED recipe (needs validated shelf life + maturation), MRP skips products without one, finished stock needs completed maturation + QC.
Screens: `/manufacturer/newAdminBusinessReadiness` (admin menu), `/manufacturer/newProductCostInputs`, `/manufacturer/newOpeningStock` (manufacturer menu). Until the migration is applied live the readiness screen shows its error/retry state.
Checklist for you: `supabase/new_BUSINESS_DATA_CHECKLIST_56_PRODUCTS.md` and fill-in sheet `supabase/new_business_data_input_template.csv`.
Note: the legacy `new_admin_set_product_manufacturer` (used by the `new-customer-orders` function) still lets a verification admin map products; the screens use the Super Admin-only RPC. Tightening the legacy path would change a deployed function and was not done.

### Live verification of the Stage 3 migration

Applied live after the user's explicit approval. Checked in a rolled-back transaction (14/14 passed): the Super Admin sees 56 products, none ready, shelf life NULL for all; a verification admin can view readiness; customer, manufacturer, supplier, attacker and anonymous users are denied; cost entry and review are role-restricted; invalid opening stock is rejected with nothing written; the cost tables have RLS on with no client write grants. The cost tables and raw material lots are still empty, so no business data was created. The readiness screen was also loaded in a browser against live and shows 56 of 56 products.

Still required from the business: the verified data listed in `new_BUSINESS_DATA_CHECKLIST_56_PRODUCTS.md`.
