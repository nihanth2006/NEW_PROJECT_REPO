# Edge Function deployment readiness (project evinazsokefuaxxgrmob)

Nothing in this document has been deployed. Supabase remains the only backend.

## Inventory
| Function | Repo | Live | verify_jwt | Frontend caller | Status |
|---|---|---|---|---|---|
| new-b2b-payments | yes | v4 | true | yes | WORKING (source audited) |
| new-stock-availability | yes | v4 | true | yes | WORKING (public aggregate actions by design) |
| new-procurement | v2 | v1 | true | yes (4 actions, all in v1) | v2 BUILT, tested locally 44/44, NOT DEPLOYED, optional |
| new-customer-orders | yes | v4 | true | yes | WORKING |
| new-customer-returns | yes | v4 | true | yes | WORKING |
| new-admin-verification | yes | v4 | true | via admin screens | WORKING (super_admin only) |
| new-notebook-tools | yes | v6 | true | yes | WORKING |
| check-payment-status | yes | v4 | true | yes | WORKING |
| verify-payment | yes | v4 | true | yes | WORKING |
| create-payment-order | yes | v4 | true | yes | WORKING |
| new-razorpay-webhook | yes | v4 | false (signature) | Razorpay | WORKING |
| new-supplier-hub | yes | none | true | yes | BUILT, tested locally 31/31, NOT DEPLOYED |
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
