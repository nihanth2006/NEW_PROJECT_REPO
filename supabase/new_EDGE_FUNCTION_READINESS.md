# Edge Function deployment readiness (project evinazsokefuaxxgrmob)

DEPLOYED 2026-12-19 on explicit approval: new-supplier-hub (v1) and new-procurement (v2). No other function, secret or migration was touched. Supabase remains the only backend.

## Inventory
| Function | Repo | Live | verify_jwt | Frontend caller | Status |
|---|---|---|---|---|---|
| new-b2b-payments | yes | v4 | true | yes | WORKING (source audited) |
| new-stock-availability | yes | v4 | true | yes | WORKING (public aggregate actions by design) |
| new-procurement | v2 | v2 (deployed) | true | yes | WORKING: live HTTP 49/49 with supplier-hub, see live tests below |
| new-customer-orders | yes | v4 | true | yes | WORKING |
| new-customer-returns | yes | v4 | true | yes | WORKING |
| new-admin-verification | yes | v4 | true | via admin screens | WORKING (super_admin only) |
| new-notebook-tools | yes | v6 | true | yes | WORKING |
| check-payment-status | yes | v4 | true | yes | WORKING |
| verify-payment | yes | v4 | true | yes | WORKING |
| create-payment-order | yes | v4 | true | yes | WORKING |
| new-razorpay-webhook | yes | v4 | false (signature) | Razorpay | WORKING |
| new-supplier-hub | yes | v1 (deployed) | true | yes | WORKING: live HTTP tests passed |
| new-business-chat | no | none | - | yes | NOT IMPLEMENTED (client falls back to RLS + RPC, works) |
| new-deliveries | no | none | - | yes | BLOCKED: tables new_delivery_shipments / new_delivery_status_history absent |
| new-preservation | no | none | - | yes | BLOCKED: table new_preservation_records absent |
| new-bi-analytics | no | none | - | yes | NOT IMPLEMENTED: needs design decision |
| new-manufacturer-analytics | no | none | - | yes | NOT IMPLEMENTED: RPC new_get_manufacturer_analytics_snapshot absent |

## Deployment commands (run only after explicit approval)
```bash
supabase functions deploy new-supplier-hub --project-ref evinazsokefuaxxgrmob
supabase functions deploy new-procurement  --project-ref evinazsokefuaxxgrmob   # optional v2 upgrade
```
Rollback: `supabase functions delete new-supplier-hub` (client falls back to RLS); redeploy v1 source of new-procurement from git history.

## Secrets
Injected by the platform: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY.
Needed by already-deployed functions (names only): RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET (test mode), RAZORPAY_WEBHOOK_SECRET, GEMINI_API_KEY (optional GEMINI_MODEL).
The two functions proposed for deployment need no new secrets.

## Local fixes this stage
- new-supplier-hub update_godown no longer calls the nonexistent RPC; ownership enforced.
- new-procurement: supplier_inbox now supplier-gated; respond_request reads body.decision (body.action is the router field).
- services/newRazorpayHelpers.ts no longer reads a VITE_ Razorpay secret.
- services/newEdgeFunctionAudit.test.ts added (7 tests).

## Tests
- Local handler harness against live Supabase (read-only / rejected-before-write): supplier-hub 31/31, procurement v2 44/44.
- Live DB payment guard (rolled back): 12/0 (no client EXECUTE on mark_paid / refund / b2b RPCs; customer and manufacturer cannot write PAID, payment events or webhook events).
- Live SQL suites earlier: 357/0, row-count fingerprint unchanged.
- bun test services: 243 pass / 48 stale legacy failures, identical to baseline.

## Blockers
Deliveries/preservation schema; analytics design; backup/PITR unverified; leaked-password protection is dashboard-only; real validated recipe, shelf-life and price data.

## Live verification after deployment (2026-12-19)
- list_edge_functions: both ACTIVE, verify_jwt true; the other 10 functions kept their versions.
- Live HTTP (real sign-ins, real function URLs): 49/49 passed. 401 without a token, 403 for customer / attacker / unapproved supplier / wrong-role callers, 405, 400, 404, 501 for QUOTE and dispatch_request.
- Write paths were tested in a rolled-back SQL transaction under JWT claims (17/17): godown update and listing sync, other users blocked by owner filter and RLS, supplier ACCEPT reserves stock, DECLINE reserves nothing, non-suppliers refused.
- HTTP calls that would persist data (a successful godown update, a successful ACCEPT) were not made, to avoid permanent live test records. All supplier and procurement tables were empty before and after; a hash of every public table's row count was identical.
- Function logs: only cold-start "booted" lines, no errors.
- Rollback: new-procurement v1 source is in git history (commit before 8804fb8); new-supplier-hub can be deleted.

## Post-deployment validation through the deployed HTTP endpoints (2026-12-19)
Fixtures were named TEST-E2E-*, created by the test accounts through the deployed functions, and removed by explicit id afterwards. All supplier/procurement tables were empty before, so no genuine record existed to modify.
Result: 36/36 passed.
- update_godown by the owning supplier: 200, new values persisted (list_godowns), listing address fields synced; customer / attacker / unapproved supplier / manufacturer: 403, godown unchanged.
- Manufacturer submit_requirement (4 requirements): 200 pending, reserves nothing.
- ACCEPT/DECLINE are supplier actions (the database rejects a manufacturer with "Only the supplier can respond"). Customer, attacker, unapproved supplier and manufacturer: 403 through both new-procurement and new-supplier-hub, no state change.
- Supplier ACCEPT 40 kg: reserved 40 / available 60. Repeated ACCEPT: 409/400 "already confirmed", stock unchanged. DECLINE 20 kg: stock unchanged.
- Over-reservation: ACCEPT 80 kg with 60 available -> 409 INSUFFICIENT_STOCK; 500 kg -> 409; both stay pending. Exact-fit 60 kg succeeds (100/0, status Reserved); a further 1 kg -> 409. Reserved never exceeds total.
- Cleanup: deleted 1 godown, 1 listing, 6 requirements, 3 stock logs, 9 notifications (all TEST-E2E-CHILLI). Afterwards the row-count hash of all 81 public tables, notification ids, supplier_profiles, manufacturer_profiles, new_product_inventory and both audit-log tables were identical to the pre-test baseline.
- Note: the update_godown response reports ingredientsCount 0 (counts are only computed by list_godowns); cosmetic.
