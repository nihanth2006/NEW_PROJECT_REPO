# PicklePro manufacturer module: ordered production deployment package

Nothing below is applied to live unless marked APPLIED. Each step needs explicit production authorization.

| # | Item | Type | Status | Rollback |
|---|------|------|--------|----------|
| 1 | `new_security_01_info_fn_lockdown.sql` | migration | APPLIED + verified (14/14 targeted, suites 01-05 pass) | rollback block at end of file |
| 2 | `new_mapping_01_history_and_rpcs.sql` | migration | APPLIED live (migration new_mapping_01_history_and_rpcs); shadow 46/0; live suites not re-run | rollback block at end of file |
| 3 | `new_recipe_workflow_01.sql` | migration | APPLIED live (migration new_recipe_workflow_01); shadow 38/0; live suites not re-run | rollback block at end of file |
| 4 | Edge Function `new-supplier-hub` | function | BUILT NOT DEPLOYED; type-checked only, not run | delete the function; client falls back to RLS/RPC path |
| 5 | Edge Function `new-procurement` v2 (commit 8804fb8) | function | BUILT NOT DEPLOYED; live runs v1 | redeploy v1 source |

## Order
1. Confirm a backup or PITR point in the Supabase dashboard (not verifiable from the tools used here).
2. Apply 2, then 3, with `apply_migration`.
3. Re-run suites: `new_mfg_01..04`, `new_recipe_master_tests`, `new_mapping_tests`, `new_recipe_workflow_tests`. Use a rolled-back transaction, not permanent records.
4. Deploy functions 4 and 5 only after steps 2-3 pass. Run an HTTP test per role.
5. Dashboard-only: Auth, Passwords, enable leaked-password protection.

## Not built
`new-business-chat`, `new-deliveries`, `new-preservation`, `new-bi-analytics`, `new-manufacturer-analytics`.
The client already falls back to RLS and RPC paths for these, so they are not blockers for the live screens.
