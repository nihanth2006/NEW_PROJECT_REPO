# Approval review: `new_supplier_01_shipments_invoices_ledger.sql`

Status: **`new_supplier_01` APPLIED to live 2026-12-19 after approval; `new_supplier_02` (privacy policy) NOT applied.** Payments untouched. No Edge Function deployed. No business data modified.
Live facts read (read-only SELECT on project `evinazsokefuaxxgrmob`): `new_supplier_ingredients` has 0 rows; none of the new tables exist; `new_purchase_orders.supplier_confirmed_at` does not exist.

## 1. Complete SQL
`supabase/new_supplier_01_shipments_invoices_ledger.sql` (sections 0-9, additive except where listed in section 2 as CHANGED). Rollback: `docs/new_supplier_01_ROLLBACK.sql`.

## 2. Everything it changes
| # | Object | Kind | Change |
|---|---|---|---|
| 0 | `new_supplier_audit()` | function (new, internal, execute revoked from clients) | writes `supplier_audit_logs` |
| 1 | `new_supplier_godowns` | table CHANGED | +6 columns (contact_person, contact_number, storage_capacity_kg, godown_type, registration_details, photo_paths), all defaulted |
| 1 | `new_godown_delete_guard` + trigger | new | blocks deleting a godown that holds stock |
| 2 | `new_ingredient_categories` | table (new) | RLS: read all authenticated; write admin only (`cat_read`, `cat_admin_write`); 14 seed names |
| 2 | `new_ingredient_category_check` + trigger on `new_supplier_ingredients` | new, **behaviour change** | rejects inserts/updates whose category is not an active admin category (live has 0 listings) |
| 2 | `new_supplier_ingredients.ingredient_category` default | CHANGED | `'Spices & Chillies'` -> `'Other Raw Materials'` |
| 3 | `new_stock_transfers` | table (new) | RLS `transfers_owner_read` |
| 3 | `new_transfer_stock()` | function (new) | RPC |
| 3 | `new_godown_stock_ledger`, `new_godown_inventory` | views (new, security_invoker) | inherit RLS of base tables |
| 4 | `new_purchase_orders.supplier_confirmed_at` | column CHANGED | nullable, added |
| 4 | `new_supplier_confirm_po()` | function (new) | RPC |
| 5 | `new_shipments`, `new_shipment_stage_history` | tables (new) | RLS `ship_party_read`, `ship_hist_party_read` (supplier owner, the PO manufacturer, admins) |
| 5 | `new_ship_stage_order`, `new_ship_create`, `new_ship_advance` | functions (new) | RPCs; `new_ship_advance` calls the existing `new_po_update_status` |
| 5 | storage bucket `new-shipment-proofs` (private) + policies `new_ship_proof_insert`, `new_ship_proof_read` on `storage.objects` | new | path `<supplier_uid>/<shipment_id>/file` |
| 6 | `new_supplier_invoices`, `new_supplier_invoice_receipts` | tables (new) | RLS `inv_party_read`, `inv_receipt_read` |
| 6 | `new_supplier_generate_invoice`, `new_supplier_record_receipt` | functions (new) | RPCs, offline receipts only |
| 6 | `new_supplier_receivables` | view (new, security_invoker) | READS `new_supplier_payment_history` PAID rows; never writes payment objects |
| 7 | grants | new objects only | anon: nothing; authenticated: SELECT (admin write on categories via RLS); writes only via RPCs; service_role all; TRUNCATE/REFERENCES/TRIGGER (and MAINTAIN on PG17) revoked from clients; RPC EXECUTE to authenticated only |
| 8 | `new_update_godown_and_sync_ingredients()` | function (new) | the Supplier Hub already calls this name; it exists in no migration, so godown edit is currently broken on live |
| 9 | `supplier_profiles_supplier_type_check` | constraint CHANGED | widened: adds `'Registered Supplier Business'`; existing rows stay valid |
| - | `ingredients_market_read` on `new_supplier_ingredients` | policy CHANGED | NOT in this file any more: split into `supabase/new_supplier_02_listing_privacy_policy.sql` (see section 3) |

Not touched: payment tables, payment RPCs, Razorpay objects, Edge Functions, secrets, existing business rows.

## 3. Exact old and new listing-privacy policy
Old (read from live):
```sql
CREATE POLICY ingredients_market_read ON public.new_supplier_ingredients FOR SELECT TO authenticated
USING (is_active AND ((SELECT is_approved_manufacturer()) OR (SELECT is_approved_supplier())));
```
New:
```sql
DROP POLICY IF EXISTS ingredients_market_read ON public.new_supplier_ingredients;
CREATE POLICY ingredients_market_read ON public.new_supplier_ingredients FOR SELECT TO authenticated
USING (is_active AND (SELECT public.is_approved_manufacturer()));
```
Unchanged sibling policy `ingredients_owner_rw` (ALL, authenticated): `supplier_user_id = auth.uid() OR is_admin()`, with check `supplier_user_id = auth.uid()`. Table privileges for authenticated (live): SELECT/INSERT/UPDATE/DELETE; anon: none.

## 4-7. Who can read supplier listings (shadow evidence, file `supabase/tests/new_supplier_03_listing_privacy_tests.sql`)
Seed: supplier A has 1 active + 1 inactive listing, supplier B has 1 active. Rows visible out of 3:

| Role | Before | After | Meaning |
|---|---|---|---|
| anon | permission denied | permission denied | blocked |
| customer | 0 | 0 | blocked |
| unapproved/attacker | 0 | 0 | blocked |
| approved manufacturer | 2 | 2 | discovery unchanged: all ACTIVE listings, no inactive |
| supplier A (owner) | 3 | 2 | own active+inactive; other suppliers no longer visible |
| supplier B (approved) | 2 | 1 | own only (was leaking supplier A active listing) |
| verification admin | 3 | 3 | oversight kept (via `ingredients_owner_rw`) |
| super admin | 3 | 3 | oversight kept |

Writes: supplier B cannot update/delete A's listing; A can update own; manufacturer cannot update. All 17 checks PASS.
Other suite results: `new_supplier_01_tests.sql` 78/78, `new_supplier_02_e2e_tests.sql` 47/47 (cross-supplier isolation of POs, shipments, invoices, receipts, godowns, ledger, transfers, audit log; customer and manufacturer restrictions).
Caveat: shadow is Postgres 16, not the live Postgres 17 engine; MAINTAIN revoke is guarded and not exercised there.

## 8. Is the migration required for the new supplier screens?
- Sections 0-9: **required** for Orders confirm/shipments/Deliveries, Invoices/receivables, Godown ledger/transfers/detail/edit, admin categories, FPO/Registered Supplier registration type. Without them those screens call RPCs/tables that do not exist on live and show errors (never mock data).
- Section 10 (the privacy policy): **not required** by any screen or workflow. Screens only read the supplier's own listings; manufacturers use the marketplace. It is a security hardening and can be applied separately.
- Split done (approved): `new_supplier_01...sql` = sections 0-9, `new_supplier_02_listing_privacy_policy.sql` = the policy only. Apply 01 first; 02 only on separate approval.

## 9. Rollback
- Full: `docs/new_supplier_01_ROLLBACK.sql`. It aborts, changing nothing, if any new table/bucket/Registered-Supplier row holds data. Syntax and execution validated on shadow inside a rolled-back transaction.
- Policy-only (data safe, always possible): re-create the old policy shown in section 3 (also commented at the bottom of the rollback file).
- Live has 0 listings and none of the new tables, so a full rollback today would lose nothing; after use, prefer policy-only and a forward fix.

## Not yet done
Browser/mobile visual verification of the supplier screens: not performed; the frontend is only type-checked and unit/contract tested.
