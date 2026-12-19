# Legacy test disposition (48 failing tests)

Status of the evidence: `bun test services/` = 274 pass / 48 fail. Every failure is an `ENOENT` or a count assertion against files that
**do not exist in this repository and never did in its git history** (`git log --all` returns nothing for them): `supabase/config.toml`,
`new_phase4a_*.sql`, `new_phase4b_*.sql`, `new_phase3_complete_rls_migration.sql`, `new_stage3_1_customer_rls.sql`,
`new_automatic_order_routing_migration.sql`, `new_order_notification_integration.sql`, `functions/_shared/customerOrders.ts`,
`functions/_shared/newSupabaseAuth.ts`, `functions/new-business-chat/index.ts`, and others. They describe an earlier architecture
(Express decommission, 20 functions, `/api/*` removal). No test was edited or deleted by me.

| Test file | Failing | Disposition | Where the intent is covered now |
|---|---|---|---|
| newPhase4bSecurityAudit | 9 | RETIRE after approval (artifacts absent) | `tests/new_phase1_rls_tests.sql`, `new_customer_rls_tests.sql`, `new_mfg_0*_tests.sql`, `new_stage*_tests.sql` (RLS, grants, anti-escalation) |
| newPhase4aDatabaseAudit | 9 | RETIRE after approval | FK/index review is now done against live catalog (`new_stage5_01_fk_indexes.sql`, advisor run) |
| newAutomaticOrderRouting | 6 | RETIRE after approval | `tests/new_mapping_tests.sql` (46), `new_customer_rls_tests.sql` |
| newPhase3CompleteMigration | 6 | RETIRE after approval | `tests/new_phase1_rls_tests.sql` |
| newStage3CustomerMigration | 5 | RETIRE after approval | `tests/new_customer_rls_tests.sql`, `new_customer_e2e.mjs` |
| newOrderWorkflowIntegration | 4 | REWRITE (idea valid: order notification + history immutable) | `new_stage1_tests.sql` covers history append-only; add a notification-integration test later |
| newSupabaseMigration | 3 | REWRITE against `.env.example` / workflow (secrets-not-in-client checks are still valuable) | partially `newEdgeFunctionAudit.test.ts` (passing) |
| newPhase6Decommissioning | 2 | RETIRE (Express already absent; `server.ts` does not exist) | n/a |
| newPhase5SystemVerification / Phase7ProductionReadiness / Phase8OperationalMonitoring / Phase9BiAnalytics | 1 each | REWRITE the CORS/verify_jwt and read-only-monitoring checks against the real files in `supabase/functions` and `.github/workflows` | `newEdgeFunctionAudit.test.ts` |

Recommendation (needs your approval, since it deletes tests): retire the 38 tests marked RETIRE; rewrite the 10 marked REWRITE.
Until then they stay as the known-baseline failures.
