# PicklePro security and database reliability audit (non-payment) — 2026-12-19
Method: read-only SQL against live project `evinazsokefuaxxgrmob` + shadow database tests. Nothing on live was changed in this audit.

## 1. Results
| Area | Result | Status |
|---|---|---|
| RLS coverage | 86 public tables, **all RLS-enabled**; 4 have RLS but no policy by design (`new_promo_codes`, `new_payment_events`, `new_razorpay_webhook_events`, `new_taste_feedback_investigations`: service-role only); 0 non-SELECT policies using `true`; 6 public-read policies are catalog/config only; 4 views are `security_invoker`. | VERIFIED AGAINST LIVE SUPABASE |
| Anonymous surface | anon can SELECT only: categories, customer_products, product_images, combos, delivery slots, checkout settings. anon executes only 2 SECURITY DEFINER functions (`new_catalog_price`, `new_get_delivery_slots`: public catalog reads). | VERIFIED AGAINST LIVE SUPABASE |
| SECURITY DEFINER functions | 167 total, **all with fixed `search_path`**. 100 callable by `authenticated`; all but 3 reference the caller (`auth.uid()` / role helpers). The 3: two public catalog readers and `new_manufacturer_set_stock`, a deliberate stub that only raises an error. 0 granted to PUBLIC. | VERIFIED AGAINST LIVE SUPABASE |
| Table privileges | **Finding F1:** anon holds TRUNCATE on 53 tables and REFERENCES/TRIGGER on 54; authenticated holds TRUNCATE on 53 and REFERENCES/TRIGGER on 65 (Supabase default grants). TRUNCATE ignores RLS; PostgREST does not expose it. Proven in the shadow DB that with these grants a client role CAN truncate (e.g. `customer_wishlist`). Fix proposed: `new_stage5_03_revoke_dangerous_table_privileges.sql`. | TESTED IN SHADOW DATABASE · PENDING USER APPROVAL |
| RLS performance | 22 policies re-evaluated `auth.uid()` per row. Fix proposed: `new_stage5_02_rls_initplan.sql` (only `auth.uid()` → `(select auth.uid())`). 184-check behavioural fingerprint (8 personas × 20 tables + write paths) is **identical before and after**; policy inventory identical. | TESTED IN SHADOW DATABASE · PENDING USER APPROVAL |
| Foreign keys / indexes | 0 tables without a primary key; 0 invalid constraints; 235 CHECK constraints; the 59 unindexed FKs are now indexed (applied earlier, live-verified). 16 unused indexes reported on empty tables: leave until traffic exists. 4 "multiple permissive policies" warnings: cosmetic, behaviour-preserving merge not attempted. | VERIFIED AGAINST LIVE SUPABASE |
| Cascading deletes | 41 FKs cascade. Child rows of a deleted **user** are removed, including `manufacturer_audit_logs` / `supplier_audit_logs` (audit rows vanish if an auth user is hard-deleted). **Finding F2:** prefer deactivating users; do not hard-delete auth users. Product deletion cascades to mapping/inventory/images: products must not be deleted. No change proposed (needs a policy decision). | REVIEWED |
| Storage | 6 of 7 buckets private; `product-images` is public by design. | VERIFIED AGAINST LIVE SUPABASE |
| RLS not FORCEd on 86 tables | Table owner/service role bypass RLS by design; clients are not owners. No action. | REVIEWED |
| Edge Function auth | 11 of 12 authenticate the caller (JWT); `new-razorpay-webhook` authenticates by HMAC. Live `verify_jwt` is true for all but the webhook. CORS is `*` with bearer-token auth (no cookies): acceptable now, tighten with an origin allowlist before launch (**F3**, not changed). | REVIEWED |
| Secrets | No secrets in tracked files or frontend; workflows reference only `SUPABASE_ACCESS_TOKEN` and the public anon key. | VERIFIED LOCALLY |

## 2. Leaked-password protection (dashboard only — not changed)
1. Supabase Dashboard → project `evinazsokefuaxxgrmob` → **Authentication → Sign In / Providers → Email** (or *Attack Protection*, wording varies).
2. Turn on **Prevent use of leaked passwords** (HaveIBeenPwned check). Also set a minimum password length of at least 8 and require mixed characters if offered.
3. Verify: sign up a test user with a known-breached password such as `Password123!`; it must be rejected. Existing users are not re-checked until they change their password.
4. Re-run the security advisor; the `auth_leaked_password_protection` warning should clear. (May need the Pro plan.)

## 3. Backup and recovery instructions (dashboard only — not changed)
**Confirm**: Dashboard → Database → **Backups**: daily backups listed with recent dates (retention depends on plan). **PITR**: Database → Backups → *Point in Time* (paid add-on; enable it before real orders are taken).
**Before every production migration**: note the time (UTC), take/confirm a restore point, apply the migration, run the smoke checks in `new_DEPLOYMENT_RUNBOOK.md`.
**Recovery drill (do once, in a scratch project, never over production):**
1. Restore the latest backup or a PITR timestamp into a **new** project (Dashboard → Backups → Restore, or "Restore to a new project").
2. Run: `select count(*) from customer_products;` (expect 56), `select count(*) from new_recipe_templates;` (56), row counts of `customer_orders`, `auth.users`.
3. Run the read-only checks from this audit (RLS enabled on all tables, FK indexes present) and `new_admin_product_readiness()` as a Super Admin.
4. Record the time taken (RTO) and data loss window (RPO) in the runbook.
**If production data is corrupted**: stop writes (disable the affected Edge Function by redeploying a 503 stub), identify the last good time from `new_order_status_history` / audit logs, restore to a new project at that time, export only the affected tables, and re-import with a reviewed script. Do not restore over production without your explicit approval.
**Edge Functions and code** are in git; **secrets** are not and must be re-entered from your password manager after a project rebuild.

## 4. Applied live after your approval ("Apply both migrations")
- `new_stage5_02_rls_initplan` and `new_stage5_03_revoke_dangerous_table_privileges`. Live verification (rolled back): 0 policies with unwrapped `auth.uid()`; `auth_rls_initplan` advisor lint gone; customer sees 15 orders, attacker 0, manufacturer 0, verification admin and super admin 15, anon denied (42501); catalog 56 products for everyone; TRUNCATE denied (42501) for customer, manufacturer, verification admin, attacker, super admin and anon; 0 dangerous grants on the 53 base tables.
- `new_stage5_04_revoke_view_privileges` (4 views only), applied after your second approval. Live verification: the ACL hashes of every other relation, the policy hash (107 policies), view definitions, column inventory and business row counts (56 products, 15 orders, 56 templates, 0 mappings, 0 lots) are **identical before and after**; 0 TRUNCATE/REFERENCES/TRIGGER grants remain anywhere in `public`; `authenticated` keeps SELECT on the 4 views; all 4 are still `security_invoker`.
- Role matrix re-run on live (rolled back; customer, manufacturer, supplier, supplier2, attacker, verification admin, super admin, anon): readiness RPC only admins; admin analytics only super admin; supplier analytics only the approved supplier; manufacturer analytics only the approved manufacturer; anon denied all views and orders; customer sees own 15 orders, others 0, admins 15; recipe templates visible only to manufacturer/admins.

## 5. New finding F4 (not changed)
`MAINTAIN` (Postgres 17: VACUUM/ANALYZE/REINDEX/CLUSTER/LOCK TABLE) is held by anon on 54 and authenticated on 65 public relations (50+4 and 61+4). PostgREST does not expose these commands, so it is not reachable through the API; a revoke is recommended as a further hardening step and needs a separate approval.
Observation (resolved, no action): view `new_recipe_coverage` returns 56 rows to every authenticated role, but it is `security_invoker` over `customer_products` (public catalog) LEFT JOIN `new_product_manufacturer_map` and `new_recipes`; RLS hides the mapping/recipe rows from customers and suppliers (they see 0 mapping rows), so they only see product id/name with NULL manufacturer and status. No recipe or manufacturer information leaks.

### F4 test status (2026-12-19)
- Step 1 (SQL review): DONE. Live is PostgreSQL 17.12, so `REVOKE MAINTAIN` is valid; migration role `postgres` owns all 90 public relations and granted every MAINTAIN privilege, so the revoke removes all 119; 0 partitioned tables or materialized views; identifiers are quoted with `%I`; scope is limited to MAINTAIN, anon/authenticated, schema public.
- Steps 2-6 (PostgreSQL 17 test run, privilege test, role regression): **BLOCKED BY EXTERNAL CONFIGURATION.** Supabase branching returned "Branching is supported only on the Pro plan or above", so no branch was created. A local Postgres 17 download was refused earlier and was not retried. Not executed anywhere; do not apply to live until a Postgres 17 run is done and you approve.
- Ways to unblock (your choice): upgrade the plan to Pro so a branch can be created; or approve a separate temporary Supabase project; or allow a Postgres 17 binary in this sandbox.

## 6. Items still needing approval
- Apply `new_stage5_05_revoke_maintain_privilege.sql` (F4). PREPARED, NOT APPLIED. Caveat: it has not been executed anywhere, because the local shadow database is Postgres 16 and `MAINTAIN` exists only from Postgres 17 (a Postgres 17 test binary could not be set up in this environment). Live baseline (read-only, 2026-12-19): 119 MAINTAIN grants to anon/authenticated across 90 public relations, 0 TRUNCATE/REFERENCES/TRIGGER, authenticated SELECT on the 4 views = 4, anon SELECT on 7 relations. After applying, run `tests/new_stage5_05_privilege_tests.sql` on live: expect 0 / 0 / 4 / 7. Safest path: try it first on a Supabase branch or a Postgres 17 copy.
- Decide on F2 (user hard-delete policy) and F3 (CORS allowlist).
