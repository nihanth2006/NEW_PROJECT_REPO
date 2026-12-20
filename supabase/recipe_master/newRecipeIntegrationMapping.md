# Recipe master: integration mapping, gaps and decisions (DRAFT, read-only analysis)

Everything below was verified read-only against the live Supabase project `evinazsokefuaxxgrmob` and the repository. Nothing was changed or deployed.

## 1. The files you listed vs what actually exists

| You listed | Reality |
|---|---|
| `app/manufacturer/newRecipeManagement.tsx` | Exists |
| `app/manufacturer/newRecipeDetails.tsx` | Exists |
| `app/manufacturer/newRecipeVersion.tsx` | **Does not exist.** The recipe entry form is `app/manufacturer/newRecipeForm.tsx` |
| `app/manufacturer/newBatchRecipeVerification.tsx` | Exists |
| `services/newRecipeService.ts` | Exists (types only). The Supabase-backed service is `services/newRecipeBackendService.ts` |
| `services/newBatchService.ts` | Exists |
| `supabase/new_recipe_management.sql`, `supabase/new_production_batches.sql` | **Do not exist.** The real migration is `supabase/new_mfg_03_recipes_production_qc.sql` |

## 2. Live recipe schema (verified)

- `new_recipes(id uuid, manufacturer_user_id uuid NOT NULL -> auth.users, product_id text NOT NULL -> customer_products.id, status, revision int, shelf_life_days int NOT NULL CHECK 1..1095, maturation_days int NOT NULL CHECK 0..365, process_notes text, submitted_at, reviewed_by, reviewed_at, rejection_reason, created_at, updated_at)`. Status check: `DRAFT, SUBMITTED, APPROVED, REJECTED, ARCHIVED`.
- `new_recipe_ingredients(id, recipe_id -> new_recipes ON DELETE CASCADE, material_key, material_name, quantity_per_kg numeric > 0, unit)` with `UNIQUE (recipe_id, material_key)`.
- `new_recipe_snapshots(id, recipe_id, manufacturer_user_id, product_id, snapshot jsonb, created_at)`: written when an admin approves.
- `new_recipe_save(product, shelf_life_days, maturation_days, process_notes, ingredients jsonb)`: requires an approved manufacturer **and a row in `new_product_manufacturer_map`** (live: 0 rows); creates or updates the manufacturer's DRAFT (new `revision` after an approved one); `process_notes` is cut to **2,000 characters**; `material_key = lower(material_name)`; unit defaults to `kg`.
- `new_recipe_submit` then `new_recipe_review` (admin only, never the owner): on approve it archives the previous APPROVED recipe and writes a snapshot, so an approved version is never overwritten.
- Live counts: recipes 0, recipe ingredients 0, snapshots 0, product-manufacturer map 0, raw lots 0, production batches 0.

## 3. Field mapping: your requirements vs the live schema

| Requirement | Live home | Status |
|---|---|---|
| Product ID | `new_recipes.product_id` | OK |
| Recipe ID | `new_recipes.id` (uuid). `RCP-...` codes in the draft are display codes | Display code has no column |
| Recipe version | `new_recipes.revision` (new row per revision) | OK |
| Status DRAFT / PENDING_VERIFICATION / APPROVED | `DRAFT` / `SUBMITTED` / `APPROVED` (also REJECTED, ARCHIVED) | OK (name mapping) |
| Approved by / date, created date | `reviewed_by`, `reviewed_at`, `created_at` | OK |
| Created by | `manufacturer_user_id` | OK |
| Audit history | `new_recipe_snapshots` on approval only | Partial |
| Reason for revision, ingredient/process change log | none | **GAP** |
| Description, taste profile, spice, sourness, oil level, veg/non-veg | none on recipes (customer-facing text lives in `customer_products`, which must not be overwritten) | **GAP** |
| Ingredient name, quantity, unit | `material_name`, `quantity_per_kg` (kg per kg of product), `unit` | OK |
| Ingredient category, mandatory/optional, allergens, prep/process loss | none | **GAP** |
| Preparation steps, equipment, temperature, duration, QC, packaging, safety, allergens | `process_notes` only (2,000 chars, newline lines) | **GAP: it cannot hold this** |
| Shelf-life status PENDING_VALIDATION | `shelf_life_days` is NOT NULL, minimum 1 | **CONFLICT** |
| Maturation PENDING_VALIDATION | `maturation_days` NOT NULL, 0 to 365 | **CONFLICT** |
| Ingredient master | none. Identity is only `lower(material_name)` shared by recipes, lots and POs | **GAP** |
| Yield, batch scaling, process losses | none stored; MRP scales `quantity_per_kg` linearly | **GAP** |

## 4. Decisions needed before Stage 4 (I will not guess these)

1. **Where do the 56 drafts live?** Recipes are per manufacturer, and live has one approved manufacturer (the test fixture "Test Pickles Pvt") and no product mapping. Recommended: a manufacturer-independent **template library** (new table) plus a function that copies a template into the caller's own DRAFT via the existing `new_recipe_save`. Nothing is seeded as an approved or manufacturer-owned recipe, and no test account gets real recipes.
2. **Shelf life / maturation:** the schema forces a number. Option A: keep the columns and store a documented placeholder (misleading, and production reads it). Option B (recommended): allow NULL plus a status column, and make submit/approve and `new_start_production` refuse a recipe whose shelf life is not VALIDATED. Option B changes existing functions and needs your explicit approval.
3. **Rich data storage:** a new 1:1 details table (jsonb sections for steps, QC, packaging, safety, allergens, version log) beside `new_recipes`, instead of overloading `process_notes`.
4. **Ingredient master:** a new table keyed by `lower(name)` so recipes, receiving and POs stay compatible. The existing tables are not altered.
5. **Units:** recipes store kg per kg (oils too, with density conversions in the master). Raw lots carry their own `unit`; MRP and the production check compare numbers by `material_key` without checking units, so lots must also be received in kg.
6. **Customer label corrections** (reported only; not changed): Curd Chilli (milk), Stuffed Chilli (salt), Andhra Tomato (mustard), unspecified oils (Spicy Lemon, Citron, Onion), "Spices" (Mixed Vegetable, Mixed Fruit), asafoetida and garam masala allergen status. Details are in `newRecipeValidationReport.md`.

## 5. MRP integration (verified from `new_mrp_plan` and `new_production_check`)

- Requirement = `quantity_per_kg` x planned kg. The draft stores **gross purchase** quantity per kg, so the requirement is the quantity to buy.
- Available stock = sum(`on_hand_quantity` - `reserved_quantity`) over ACTIVE, unexpired lots with the same `material_key`; reserved inventory is already netted out.
- Inbound = confirmed purchase orders (`CONFIRMED, DISPATCHED, PARTIALLY_RECEIVED`) matched by `lower(material_name)`.
- Output per material: `required`, `usableStock`, `inboundOnOrder`, `shortfall`, `shortfallAfterInbound` (the procurement quantity).
- A product without an **APPROVED** recipe is reported under `productsWithoutApprovedRecipe` and `new_production_check` returns "No approved recipe": production verification is already blocked for missing or unapproved recipes.
- Safety stock (0, 10, 15, 20%): not in the RPC. `services/demandForecastingEngine.ts` applies `safetyStockPct` (default 0.15, clamped 0 to 0.5) to the forecast, and the planned kg passed to MRP already includes the buffer. No second engine is needed.

## 6. Cost simulator integration (verified from `new_cost_calculate`)

- Costs a **completed batch** from the unit cost recorded on each consumed raw lot plus an `expenses` list (labour, packaging, processing, other), then computes cost per kg and gross margin = (price - cost) / price x 100.
- If any consumed lot has no price it returns `materialCostComplete = false` and no COGS or margin, so it never invents prices. This is the existing "PRICE DATA MISSING" behaviour.
- There is **no pre-production estimate from recipe quantities.** Price sources exist in the schema (`new_raw_material_lots.unit_cost`, `new_supplier_ingredients.price_per_kg`, `new_purchase_orders.price_per_unit`, quotation prices) but all hold **0 rows** live (one open-request offer exists), so every ingredient is PRICE DATA MISSING today.
- The 30% and 40% targets and suggested selling price (cost / (1 - margin)) are not computed by any backend function; they would be a new, price-gated calculation. Not built.
