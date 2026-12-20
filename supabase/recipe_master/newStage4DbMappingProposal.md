# Stage 4: proposed database mapping and migrations (NOT APPLIED)

Status: written and tested on a local shadow PostgreSQL only. Nothing has run against the live project.
Decisions D1-D6 approved. Stage 5 (approval to apply) is still required.

## Files
| File | Purpose |
|---|---|
| `supabase/new_recipe_master_01_schema.sql` | Additive schema, guards, RLS, two RPCs |
| `supabase/new_recipe_master_02_seed.sql` | Generated seed: 71 ingredients, 56 DRAFT templates, 338 template ingredients (idempotent) |
| `supabase/recipe_master/newRecipeMasterSeedBuild.mjs` | Regenerates file 02 from `newRecipeMaster.json` |
| `supabase/tests/new_recipe_master_tests.sql` | 33 checks, rolled back |

## What 01 creates
| Object | Decision | Notes |
|---|---|---|
| `new_ingredient_master` | D4 | Key = `lower(name)`, the same key used by recipes, lots and POs. Allergens, density, prep loss, storage, safety note. |
| `new_recipe_templates` | D1 | Manufacturer-independent library. One row per product and version. Rich sections as jsonb: basic info, yield and scaling, 16-phase process, special instructions, QC, packaging/storage, food safety, version log. Statuses DRAFT, UNDER_REVIEW, VERIFIED, RETIRED. |
| `new_recipe_template_ingredients` | D1, D5 | `quantity_per_kg` = gross purchase kg per 1 kg finished (what MRP multiplies). Also finished g, prep loss, process loss, mandatory, main, label flag. FK to the master, so no unknown or duplicate ingredient. |
| `new_recipe_details` | D3 | 1:1 with `new_recipes`; same jsonb sections plus revision reason. |
| `new_recipes.shelf_life_days`, `maturation_days` | D2 option B | Now nullable. Existing range checks still apply to non-null values. New `shelf_life_status` (derived by trigger). |
| `new_recipes_validation_guard` trigger | D2 | A recipe with NULL shelf life or maturation cannot become SUBMITTED or APPROVED. Production only reads APPROVED recipes, so `new_start_production` cannot see a null. No existing function is rewritten. |
| Template immutability triggers | rule: never overwrite approved | A VERIFIED template cannot be edited or deleted; a change is a new version row. |
| `new_recipe_from_template(template, reason)` | D1 | Copies a template into the caller's own DRAFT by calling the existing `new_recipe_save`, so approved-manufacturer, product-assignment, SUBMITTED lock and revision rules still apply. Shelf life stays NULL. |
| `new_recipe_template_verify(template)` | | Admin only. Records who verified and when. |
| RLS | | Templates, master and details are read-only to approved manufacturers and admins (details: owner or admin). Customers, suppliers and unapproved users read nothing. All writes go through definer functions or service_role. |

## Integration
- **MRP and production check:** unchanged. They read `new_recipe_ingredients` of APPROVED recipes, so a template feeds MRP only after a manufacturer copies it and an admin approves it. Verified in the test (10 kg plan needs 8.267 kg Raw Mango).
- **Safety stock 0/10/15/20%:** unchanged, still applied to planned kg in `demandForecastingEngine.ts`.
- **Cost:** `new_cost_calculate` unchanged. No price data exists, so cost shows PRICE DATA MISSING. A pre-production cost estimate is not part of this migration.
- **Status mapping:** template DRAFT/UNDER_REVIEW/VERIFIED; recipe DRAFT/SUBMITTED(=PENDING_VERIFICATION)/APPROVED.

## Test results (shadow DB)
- New suite: 33 of 33 pass (seed integrity, RLS reads and writes, copy to draft, shelf-life guard, existing save/submit/approve path, MRP, revision 2 leaves approved v1 untouched, template immutability, FK rejection).
- Regression: `new_mfg_03` 55 of 55, `new_mfg_04` 44 of 44 after applying 01 and 02.
- Seed rerun is idempotent (no duplicates).

## Not in these migrations (needs your decision)
1. **Manufacturer mapping:** `new_product_manufacturer_map` is empty live. Copying a template requires a row there. I did not seed it; assigning products to a manufacturer is a business decision.
2. **Maturation:** `new_recipe_save` stores `coalesce(maturation, 0)`. A recipe with a validated shelf life but no maturation value would record 0 days. Say if you want a stricter rule.
3. **Frontend:** no screen reads templates yet (`newRecipeForm.tsx` and `newRecipeBackendService.ts` untouched). Adding a "Start from template" action is a separate step.
4. **Customer label corrections** (D6) remain reported only: Curd Chilli milk, Stuffed Chilli salt, Andhra Tomato mustard, unspecified oils, "Spices".

## Risks of applying
- Live `new_recipes` has 0 rows, so the column change touches no data. It is additive and reversible only by re-adding NOT NULL while no NULL rows exist.
- Migration 02 inserts about 465 rows into 3 new tables. It does not touch `customer_products` or any recipe.
- Requires `is_admin()` and `new_mfg_manufacturer_info()` (both exist live).
