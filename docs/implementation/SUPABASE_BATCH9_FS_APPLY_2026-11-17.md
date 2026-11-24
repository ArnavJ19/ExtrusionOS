# Supabase Batch 9 and FS migration application

Verified client date: 17 November 2026. Target: **AlExMS**, project `pkawmdxtmsdgigsehcmb`, PostgreSQL 17.6.

All **15 requested migrations** are applied: six FS foundation migrations, eight FS Batch 2 migrations and Autopilot Batch 9. The hosted ledger increased from 288 to **303** entries. Batch 9 was applied after the FS migrations, following the user's requested retry order; that order was separately replayed and tested.

Only these fifteen sources were applied. Autopilot Batch 10 and the later FS migrations appearing during this work are outside this receipt. Original migration source files were not rewritten or merged between checkouts. The source manifest records the owning file and SHA-256 digest.

## Applied ledger mapping

| Local source | Hosted migration version |
| --- | --- |
| `20261116090000_fs_audit_access_and_rpc_boundary.sql` | `20261115170743` |
| `20261116091000_fs_approved_alloy_chemistry.sql` | `20261115170822` |
| `20261116092000_fs_structural_reference_keys.sql` | `20261115170827` |
| `20261116093000_fs_packaging_reconciliation.sql` | `20261115170833` |
| `20261116094000_fs_release_evidence.sql` | `20261115170901` |
| `20261116095000_fs_retire_public_rpc_variants.sql` | `20261115173008` |
| `20261117090000_fs_history_integrity.sql` | `20261117135923` |
| `20261117091000_fs_invoice_packed_keys.sql` | `20261117135156` |
| `20261117092000_fs_privileged_commands.sql` | `20261117135204` |
| `20261117093000_fs_production_line_keys.sql` | `20261117135422` |
| `20261117094000_fs_access_review_and_invitations.sql` | `20261117140001` |
| `20261117095000_fs_stock_ledger_capture.sql` | `20261117140008` |
| `20261117100000_fs_billet_identity_reconciliation.sql` | `20261117140014` |
| `20261117101000_fs_document_weighing_evidence.sql` | `20261117140020` |
| `20261116100000_autopilot_batch_9.sql` | `20261117140332` |

Supabase MCP `apply_migration` performed every hosted schema write. Initial approval-service usage failure and expired confirmation requests did not execute those requests. Successful retries used the same approved SQL. The ledger was reread to avoid duplicate application.

## Hosted verification

- All fifteen migration names and versions are present.
- All **99 affected function definitions** were verified against the combined local replay: 97 normalized body hashes match; the two cutover functions have identical SQL token streams, including quoted literals, with formatting/comments accounting for the differing hashes. Existing hosted source formatting was preserved.
- All **32 new public tables** exist with RLS enabled. Neither `anon` nor `authenticated` has direct INSERT/UPDATE/DELETE privileges on those tables.
- Business-history cascading foreign keys fell from **48 to zero** across quotes, orders, jobs, foundry batches, dispatches, invoices and payments.
- Invoice packed-row/dispatch columns are stored generated keys. Direct receipt UPDATE/DELETE, direct die INSERT and direct audit-log mutations are denied to application roles.
- Obsolete public receipt aliases are absent and private canonical receipt posting exists.
- Batch 9's `cash.forecast_snapshot` and `stock.arrival_reservations` jobs are registered as nightly/hourly. Existing hourly, morning and nightly pg_cron schedules are active. Their subsequent scheduled execution was not observed during this apply.
- `foundry_chemistry_tests.fs_chemistry_specification_fk` remains **NOT VALID as authored**. New references are enforced; historical validation is a separate stage. There are currently zero chemistry-test rows and zero orphan specification links.
- Approved alloy specifications are still empty. No chemical limits, physical openings, approvals, instrument settings or factory facts were invented.

Exact catalog evidence, version mapping, source hashes, advisor summaries and verification limits are in `docs/evidence/SUPABASE_BATCH9_FS_APPLY/hosted-apply-receipt.json`. Function comparison evidence is in `cutover-token-comparison.json`; the attempt journal is in `apply-attempt-journal.json`.

## Local verification

A read-only replay overlay combines the newer root Autopilot history with the fourteen FS migrations from their owning development checkout. It pins the requested sources and excludes newer unrelated batches. It completes synthetic packed-line invoice provenance and explicitly sets the register fixture's Indian timezone after initialization; it does not weaken migration constraints or alter production SQL.

- PGlite: **324 files**, comprising two baselines and 322 combined migrations. Original order and the FS-before-Batch-9 order pass schema contracts.
- Native PostgreSQL 17.12: the same 324 files and schema/security contracts pass. The isolated task-owned cluster was stopped.
- Native authorization: 15 roles plus inactive/foreign identities, 1,054 batch-2 DML refusals, 204 foundation audit refusals, 68 RPC checks and 68 seeded visibility checks.
- Native concurrency: duplicate chemistry/die submissions produce one fact/one audit; a pending laboratory failure serializes with and blocks physical allocation.
- Final focused combined SQL suite: **49/49 passed**, zero failures/skips.
- Final complete repository suite: **3,475/3,475 passed**, zero failures, cancellations or skips. This run included separately added shared-checkout work without expanding the hosted migration scope. Evidence: `docs/evidence/SUPABASE_BATCH9_FS_APPLY/full-tests.log`.
- Lint: PASS, zero errors and five existing warnings. Typecheck: PASS. The two new verification tools also pass focused ESLint.
- The final standalone `npm run typecheck` repeat also passed (exit 0), recorded in `typecheck-current.log`.
- Production build compiled successfully, then failed TypeScript on `lib/validations/nitriding.ts:4` (TS2345: `ZodCoercedNumber<unknown>` is not assignable to a string/number Zod input). That shared file is outside this operation's edits. Earlier typecheck passed before the build observed that later shared source state. The failure is separate from the successful hosted schema application.
- All **345 original evidence-image hashes** were verified after the complete suite; **141 regenerated images** were restored to their initial contents. Regenerated copies are retained in the task visualization directory. Evidence: `docs/evidence/SUPABASE_BATCH9_FS_APPLY/preserved-evidence.log`.

The initial combined SQL failures came from incomplete synthetic invoice sources and a register date fixture near the Indian day boundary. Both were corrected in the test adapter. No migration or authorization rule was weakened to make a fixture pass.

## Existing advisories and acceptance

The security advisor still reports the **same 23 pre-existing view findings classified as ERROR**, 116 RLS-without-policy informational findings, one anonymous definer-function warning and the leaked-password-protection setting warning. Authenticated definer-function findings rose from 208 to 239 as explicit command gateways were added; that category is recorded rather than equated with a proven authorization bypass. The new public tables have RLS and no direct client write grants.

Relevant Supabase remediation references: [view security](https://supabase.com/docs/guides/database/database-linter?lint=0010_security_definer_view), [RLS policies](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy), [anonymous functions](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable), [authenticated functions](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable), and [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). This operation does not certify the entire project as security-clean.

This is a database deployment. It does **not** deploy frontend/server code, change live Auth configuration, send customer messages or complete factory UAT. Deploy the matching code that uses the new audited commands before relying on the new UI workflows. Authoritative alloy specifications, independent weighing approvals, real physical reconciliation, instrument checks and signed-in Auth/JWT/Storage acceptance remain operator/environment gates.

The previously partial FS parent features remain partial. Hosted schema application does not complete all-material stock authority, legacy billet retirement, many-line output attribution, the full permission matrix, session/MFA lifecycle or the other remaining parent requirements. Earlier implementation reports saying “not applied” describe their original close-out; this receipt supersedes their hosted-state snapshot.

Both shared checkouts and unrelated newer work were preserved. This operation created no branch/worktree, commit, push, merge or frontend deployment.

## Final close-out

A final MCP ledger read on 17 November 2026 confirms all fifteen requested migration names and their recorded versions, with no missing entries. The latest applied request is `autopilot_batch_9`, version `20261117140332`; the ledger contains 303 entries. The full test suite, final standalone typecheck and evidence restoration are complete. The recorded application build attempt failed on the unrelated nitriding schema type; no successful build repeat is claimed. The hosted/factory acceptance limits remain explicit.
