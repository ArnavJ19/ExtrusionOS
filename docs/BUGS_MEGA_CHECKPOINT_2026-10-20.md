# BUGS-MEGA continuation checkpoint

Checkpoint: 20 October 2026, 15:15 IST. Hosted recheck: 09:45:50 UTC / 15:15:50 IST.

## Current result

R25's automatic billet-allocation defects are fixed, regression-tested and applied to the matched Supabase project. R24's previously applied allocation-options reader is verified. The final full suite passes **1,725 tests across 76 suites**, with zero failures, skips or cancellations. Final lint, typecheck and the 154-page production build pass.

The original request to finish the complete bug register is **not fully complete**. A00 and the real-login, Storage, concurrent-session, historical/physical and operator acceptance gates remain open. Verified source changes are saved on disk in `codex/v1`, but have not been committed, pushed or fast-forwarded into `main`. The application has not been deployed.

## Work completed

1. Read the complete `BUGS-MEGA.md` register, current handover, consolidation record, applicable instructions, Supabase skills, migration reports and relevant allocator/application/test sources. Rechecked current source rather than treating historical handovers as current evidence.
2. Confirmed the existing two-checkout layout. Both branch tips remain at baseline `61a1530`; development changes are in `.worktrees/codex-v1`. No additional Git branch or worktree was created.
3. Connected through the selected Supabase plugin and matched `pkawmdxtmsdgigsehcmb` to the local application URL. Inspected its ledger, tables, function definitions/grants, advisors and relevant logs.
4. Found that R24 had already been applied after its handover. Verified its exact body, authenticated-only access and company-scoped response for every existing billet. Avoided repeating that migration.
5. Reproduced R25 in the actual SQL fixtures: whitespace/case-normalized compatible material was missed by automatic allocation, and remaining work on one dispatched profile could allocate a billet to another completed profile. Four of five behavioral cases fail before the repair; the control passes.
6. Created the forward migration through Supabase CLI 2.109.1. Shared R22's exact per-profile eligibility helper, aligned material normalization, rechecked locked order/requirement state, excluded production-linked stock and retained priority/date/source precedence. The migration preserves existing allocations and physical quantities.
7. Added 44 SQL regressions and integrated the migration with the audit-catalog/preflight checks. Corrected an existing browser test to wait for confirmed React unmount before resolving late callbacks; its assertions and timeout are retained.
8. Rehearsed the full R24 and R25 scripts against an empty reconstruction of a freshly exported hosted catalog. This is a PGlite fixture replay, not full historical migration or hosted Auth acceptance.
9. Applied R25 through the Supabase plugin, verified its ledger entry and exact body/ACLs, executed the deployed function in an explicitly rolled-back transaction, and compared complete row digests afterward.
10. Updated the issue register, R24 status and migration reconciliation report. Created the detailed R25 report and portable evidence containing baseline failures, subsequent failures, successful checks, hosted metadata and rollback proof.

## Hosted database

| Check | Verified result |
| --- | --- |
| Matched project | `pkawmdxtmsdgigsehcmb` |
| R24, already present at intake | `20261020085531` / `manual_billet_allocation_options` |
| R25 source file | `supabase/migrations/20261020090729_priority_billet_allocation_integrity.sql` |
| R25 applied ledger entry | `20261020092500` / `20261020090729_priority_billet_allocation_integrity` |
| R25 application time | 09:25:00 UTC / 14:55:00 IST |
| R25 body | Exact reviewed-source match; normalized MD5 `b67a901487c6ff8cc10db9d3c8511694` |
| R25 client execute | Anonymous=false; authenticated=false; existing internal callers retained |
| Hosted migration ledger | 86 records |
| Consolidated local inventory | 182 SQL files / 170 distinct versions |
| Recent source comparison | All 29 October files have expected current objects and final bodies represented; no recent gaps |
| Public business tables | 175, all with RLS enabled |
| Other catalog totals | 23 views; 294 public/private functions; 600 policies |
| Deployment preflight | 16 groups passed, covering 24 required public RPCs and 14 columns |
| R24 positive read | 48/48 billets return valid bounded company-scoped pages under authenticated SQL role |
| R24 negative reads | Anonymous and missing identity reject |
| Historical review | Seven exception queries return zero rows |
| R25 deployed execution | Successful, then explicitly rolled back |
| Exact rollback comparison | Billets, orders, requirements and notifications have unchanged complete row digests |
| Recorded totals, rechecked | 10 orders; 48 billets; 13,711.728 kg; zero invoices/payments |

No table, index, new endpoint, RLS policy or general write grant was introduced. The Supabase migration updates the existing internal allocator. Recorded quantities and zero exception rows do not establish physical inventory accuracy.

Security advisory counts are unchanged: 22 security-definer views, 57 authenticated security-definer entry points, one private RLS table without client policies, and disabled leaked-password protection. These are recorded with context and reference links in the detailed report. They have not been silently reclassified as resolved. Existing PDF, financial and report implementations were preserved.

## Verification commands

| Command/check | Final outcome |
| --- | --- |
| `npm test` | 1,725 passed / 76 suites; zero failures, skips or cancellations |
| New automatic allocator SQL checks | 44 passed |
| Focused allocator/catalog integration | 165 passed |
| Allocation panel regression | 30 passed |
| `npm run lint` | Passed; final background process completion rechecked after interruption |
| `npm run typecheck` | Passed; final background process completion rechecked after interruption |
| `npm run build` | Passed; 154 generated pages |
| Catalog replay | Whole R24 and R25 scripts passed against fresh empty catalog reconstruction |
| Hosted checks | Ledger, body, ACLs, RLS, 16 preflight groups, reader controls, runtime rollback and digests passed |
| `npm run test:e2e:staging` | Blocked by the safety gate; dedicated staging configuration is absent |

Browser checks use the already installed Chromium cache at `C:/Users/arnav/AppData/Local/ms-playwright` and require loopback access. The initial sandboxed full run failed because that cache was not selected. A browser retry inside the sandbox could not load its loopback fixture pages. The subsequent complete run passed 1,724 tests and failed the existing unmount-order test; that test was corrected and the final complete rerun passes all 1,725. The initial build could not fetch the existing Google Font inside the network sandbox; the production build with network access passed. All failure logs are retained.

Build verification used synthetic public Supabase values. Hosted SQL-role probes use transaction-local claims; no real signed-in browser acceptance is inferred from them.

## Staging attempt and machine state

After the user delegated staging selection, a disposable local Supabase stack was selected. The configured hosted project has no existing development branches. No paid project or branch was created.

The installed Docker engine was initially unavailable. Starting Docker Desktop in the background failed because `C:/Users/arnav/AppData/Local/Docker/run/sailor-ingest.sock` could not be accessed. The runtime directory contained four zero-length reparse-point entries last written in August. With the backend and Docker service stopped, the directory was renamed recoverably to:

`C:/Users/arnav/AppData/Local/Docker/run.pre-extrusionos-a00-20261020`

A new `Docker/run` directory was created and startup retried. Startup then failed at:

`C:/Users/arnav/AppData/Local/docker-secrets-engine/engine.sock`

At this checkpoint no Docker Desktop/backend processes were observed, and the Docker engine pipe remains unavailable. The original runtime backup and the fresh runtime directory both remain. The secrets-engine path was not modified. No Docker data-volume reset, local Supabase stack, new Auth user or staging business fixture was created. Further Docker repair or restoration of the preserved runtime state remains a separate pending infrastructure step.

## Files and Git state

New source: the R25 forward migration and `tests/priority-billet-allocation.test.mjs`.

Modified source/tests: `scripts/test-audit-migration-integration.mjs`, `sql/audit-deployment-preflight.sql`, `tests/audit-migration-integration.test.mjs` and `tests/billet-allocation-panel.test.mjs`.

Updated/created documentation: `BUGS-MEGA.md`, `docs/BUGS_MEGA_R24_ALLOCATION_OPTIONS_2026-10-20.md`, `docs/MIGRATION_RECONCILIATION_2026-10-20.md`, `docs/BUGS_MEGA_R25_AUTO_ALLOCATION_2026-10-20.md`, this checkpoint and `docs/evidence/BUGS_MEGA_2026-10-20/R25/`.

The development checkout additionally has generated `tsconfig.tsbuildinfo` changes and an untracked `debug.log`. The root checkout has generated `.codebase-memory/artifact.json`, `.codebase-memory/graph.db.zst` and `next-env.d.ts` changes. These were preserved. No source commit, branch fast-forward, push, pull request or application deployment occurred in this continuation.

## Pending work

1. Resolve the staging infrastructure blocker. Keep any fixtures isolated and retain the staging safety gates.
2. Complete real-login JWT/RLS and Storage checks, independent-session allocation/reservation/dispatch/numbering/scheduling races, and signed-in operator journeys.
3. Complete historical migration lineage and physical/source-document reconciliation where required; catalog equality and zero exception reports cannot supply missing historical facts.
4. Finish generated-file/evidence housekeeping, review the final diff, commit verified changes on `codex/v1`, then fast-forward `main` according to `AGENTS.md` while preserving root generated changes.
5. Record application deployment separately if later authorized. Do not mark A00 or the entire issue register closed from the checks completed so far.

Detailed implementation and evidence: [R25 report](BUGS_MEGA_R25_AUTO_ALLOCATION_2026-10-20.md), [machine-readable verification](evidence/BUGS_MEGA_2026-10-20/R25/verification.json), [final full-suite log](evidence/BUGS_MEGA_2026-10-20/R25/full-tests-final.log).
