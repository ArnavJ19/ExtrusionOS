# FS batch 1 implementation report

Date: 15 November 2026. Final local verification is complete. Of ten selected recommendations, six are IMPLEMENTED and four remain PARTIAL. There are zero selected BLOCKED or VERIFIED_EXISTING items. The six new migrations remain local and unapplied to hosted environments.

## Scope and provenance

The user selected `codex/v1` and preservation of both dirty checkouts. Development stayed in `.worktrees/codex-v1`, at initial commit `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. The root reference was `8bbfcb846e63133a19af34d0138da5360deed7f9` on `feat/autopilot-batch-8`, 15 commits ahead. This batch creates no commit, branch or worktree, and performs no push, merge, production deployment, hosted DDL, Auth configuration change or customer contact. Existing root Autopilot/PDF/report work was not ported or replaced.

The entire original `../../../../FABLE_SUGEGSTIONS.md` was read, including the corrected later findings through FS-139. SHA256: `C7A64D529734A139BE1CB29C2DA452653AA823AC63271A101DB348FC60D3B3F6`. The source file is in the root checkout; its spelling is intentional. Project instructions, architecture/consolidation documents, audit remediation records and NOV/Autopilot catalogues were inspected. The knowledge graph was used for discovery, with SQL and literal searches where it returned insufficient results.

No progress tracker existed in either checkout. `FS_PROGRESS.json` inventories every FS ID, preserving overlaps and dependencies. Acceptance checklists for the ten selected items were recorded there before implementation. NOT_STARTED means not reconciled to full acceptance in this run; it does not assert that all older capability is absent. No existing user work is counted as newly completed. FS-119 is SUPERSEDED by its parent FS-08 and is never counted twice.

Selection: FS-03, FS-04, FS-06, FS-08, FS-90, FS-93, FS-96, FS-112, FS-116, FS-136. The order follows the roadmap's safety work: audit/access and callable boundaries, approved chemistry, structural references and packaging reconciliation, then application/CI integration. A coherent stage of an XL item remains partial. FS-02 lacks a dedicated staging target; FS-05 requires factory counts and a parallel run; FS-45 needs an approved backup destination/plan and a restore drill. Their external dependencies were not bypassed to claim ten completions.

## Selected implementation

| FS | Original gap and resulting behavior | Database changes | Verification | Final status |
| --- | --- | --- | --- | --- |
| 03 | Added PR/push/nightly/manual quality gates; configurator tests are included; audit output excluded from lint. Real PostgreSQL 17 replay includes independent-session retry testing. Main is currently unprotected and the workflow has not run remotely. | Executable schema/security assertions; no hosted changes. | Lint, types, complete tests, build, two replay engines, dependency audit. | PARTIAL: remote required-check enforcement is absent. |
| 04 | About shows actual runtime commit/deployment and applied migration separately. Owner can approve the reviewed pairing with an evidence note; unavailable or mismatched values remain explicit. | Immutable company-scoped software_releases; real migration-ledger reader; owner approval RPC and audit. | Release contract, action and actual-role SQL tests. | IMPLEMENTED locally; hosted acceptance pending. |
| 06 | Owner/admin can review reasoned staff deactivation, reactivation and role changes. Access columns cannot be changed by a direct client update. Existing owner invitation flow is preserved. | Non-recursive staff policies; company/actor/target locks; last-owner, self-change, dealer boundary and privileged-target guards; transactional old/new audit. | Actual-role refusals, idempotent offboarding/recovery and phone/desktop review forms. | PARTIAL: invitation lifecycle, global sign-out, MFA reset, periodic review and custom roles remain. |
| 08 | Packaging reconciliation identifies missing/ambiguous mapping, incompatible units and differing projections. Existing issue/return posting refuses drift atomically. No opening stock is invented. | Reuses the existing movement/projection model with row locks and guarded posting. | Independently checked packaging quantities, returns, whole-transaction refusal, search and pagination. | PARTIAL: seven material models and all stock writers are not unified. |
| 90 | Browser-authored audit insertion is removed. Exports derive actor, company, selected tables and row counts on the server; failed audit persistence withholds a download. Partial-export manifests remain visible. | Audit table INSERT/UPDATE/DELETE privileges revoked; compliance read policy narrowed; retention/recovery commands audit in the same transaction. | Four export handler tests; actual-role table refusals; native PostgreSQL matrix. | IMPLEMENTED locally; hosted JWT acceptance pending. |
| 93 | React request cache deduplicates session work and replaces the staff wildcard projection. Existing authentication redirects remain intact. | None. | Five simultaneous consumers: one Auth call and one staff query; separate contexts are isolated. | IMPLEMENTED; busiest hosted-page latency measurement unavailable. |
| 96 | Inert rule builder is removed from the route with a clear explanation. Real scheduled jobs and alert resolution remain usable. Historical rules/runs are preserved. | Client writes to inert automation tables revoked. | Real scheduled job invocation and denial of fabricated runs; route regression. | IMPLEMENTED. |
| 112 | Versioned approved alloy specifications supply both browser hints and server evaluation. Impossible compositions are refused; no manual pass/fail picker or Wikipedia limits remain. Failed readings remain recorded and block release. | Independently approved specifications; server-computed result, immutable approved tests, revision and retry binding, heat release and further billet-use gates. | Arithmetic boundaries, missing/unknown elements, roles, stale master, duplicate/concurrent requests, failed retest, mobile/desktop success and recovery. | IMPLEMENTED locally; factory must supply approved standards and accept the workflow. |
| 116 | Fifteen concrete soft references gain company-scoped RESTRICT keys. Data health reports orphans and validation. Historical invalid rows remain unchanged. | NOT VALID then validate only clean constraints; reuse suitable indexes. New ambiguous maintenance links refused while old unchanged references remain readable/updatable. | Orphan-preservation replay, new invalid/cross-company key refusals and live health results. | PARTIAL: maintenance_record_id has no canonical parent table. |
| 136 | Only the versioned eleven-argument quotation conversion remains public. Unused seven/nine-argument wrappers are dropped. Current receipt posting logic is preserved privately and the canonical command is rewired. | Old public variants retired; private.post_dealer_receipt has no client execute grant. CI refuses callable overloads/legacy names and obsolete public variants. | Canonical quotation/receipt regressions, full schema replay and privilege assertions. | IMPLEMENTED. |

## Workflows and controls

### Chemistry and foundry

Quality, owner or admin drafts a specification with a real source reference and explicit element bounds. A different quality user or owner approves it. The database allocates the revision and supersedes the previous current approval. There are no seeded factory limits. Draft bounds must be numeric, physically possible, complete and unique by element.

Foundry detail loads the current approved master and accepts measured percentages, stage, reference and notes. The database checks that the operator reviewed the current specification, computes the result itself and records its exact specification ID. The legacy public recorder also computes its result, so passing an old manual `p_result='pass'` does not bypass evaluation. Missing or unapproved reported elements and impossible totals are refused. Failed but physically possible readings are retained.

A request UUID is bound to the exact submitted payload and operator. Identical retries return the existing result, changed retries are refused, and a two-backend test proves one record/one audit under overlap. After a confirmed submission the form disables it; Record another sample creates a fresh request. An independent person approves a passing test. The latest recorded chemistry must pass, and the heat must be formally released before further in-house billet allocation, issue or consumption. A failed retest blocks further use. This is not a downstream recall system: FS-11 still covers material already produced or dispatched.

The conservative gate requires the current approved alloy revision. Approving a new revision can require reviewed retesting of earlier-master material before further release/use. Quality must plan that transition for live lots; the application does not silently approve historical evidence against changed limits.

### Access and audit

Only an active owner/admin can execute the access command. The database locks the company, rechecks the actor, locks the target and checks same-company scope. An admin cannot change owner/admin access or grant those roles. Self-change is refused, an active owner must remain, and dealer/factory identities cannot be interchanged by changing a role. Repeated deactivation is harmless and produces no duplicate audit.

Staff may update only their own contact columns directly. Inactive staff retain enough self-row access to see the suspended-account state; protected operational data is unavailable. This does not revoke Auth refresh tokens globally or reset MFA.

All four audit tables deny direct client mutation. Server-only helpers use the existing privileged server client; no privileged key is imported into the browser. Data-center retention and restore audit metadata is constructed from validated commands inside the transaction. Export metadata derives from the actual server operation, with stable server pagination, an allowlist, a 10,000-row per-table cap and no-store downloads. Core export still carries its existing skipped/error manifest; incomplete data is never labeled a complete backup.

### Stock and structural references

Packaging reconciliation shows what is known, including absent mappings as absent rather than zero. Equal projections do not prove a physical count or a complete stock ledger. Posting requires an existing, unambiguous inventory mapping with compatible units and matching starting balances; issue and return use the existing posting path. A failed check aborts the source transaction.

The fifteen keys cover die corrections/trials/health/sample events; order costing/profit/export/tender conversion; production exception order/machine; remnant source job; customer-linked toll movements/statements/technical queries; and transfer profile. Each joins company_id and id and restricts deletion. Orphans are reported, not discarded or silently nulled. Hosts with orphans retain unvalidated constraints until a reviewed correction and validation. expense_ledger.maintenance_record_id has no established parent, so inventing a maintenance table would create a false relationship; that one reference remains unresolved.

### Release and CI

Settings About separates three facts: runtime identity, actual latest applied ledger version and the latest owner-approved pairing. A repository migration filename is never substituted for hosted ledger evidence. Approval is immutable, stores actor/time/note, and rechecks the current runtime values on the server and reviewed ledger version in the database. Historical schema/body parity is not implied by a matching latest version.

The GitHub workflow has an application gate and native PostgreSQL gate, aggregated by Release gate. Both must succeed. Its token is read-only, checkout credentials are not persisted, official actions are pinned to verified commits, and Node 22 matches the repository engine. The PostgreSQL service is version 17. The local native checker only accepts an empty local fs_replay database or an explicitly labeled task container. CI provides a fresh cluster; for local reuse, use a fresh dedicated cluster as roles are cluster-scoped.

## Migrations and affected files

Six new migrations, in order:

1. `supabase/migrations/20261116090000_fs_audit_access_and_rpc_boundary.sql`.
2. `supabase/migrations/20261116091000_fs_approved_alloy_chemistry.sql`.
3. `supabase/migrations/20261116092000_fs_structural_reference_keys.sql`.
4. `supabase/migrations/20261116093000_fs_packaging_reconciliation.sql`.
5. `supabase/migrations/20261116094000_fs_release_evidence.sql`.
6. `supabase/migrations/20261116095000_fs_retire_public_rpc_variants.sql`.

They have only been applied to disposable local databases. No business tables/columns or historical records were dropped. Two unused public function definitions were removed after consumer review. The still-used receipt implementation was moved and renamed, preserving its body and the current public contract.

`FS_PROGRESS.json` lists the exact production files for each selected item. Main additions are `lib/actions/fs-foundation.ts`, `lib/quality/alloy-specifications.ts`, `lib/releases/release-state.ts`, measured chemistry/specification/release approval components, the export handler, alloy master routes, Inventory reconciliation, Settings data health/About, the CI workflow and native replay utilities. Existing authentication, access, foundry/quality, data-center and navigation paths were extended. The old generic chemistry action and hardcoded alloy hints were removed from their callers.

New regression files: `tests/fs-foundation-sql.test.mjs`, `fs-contracts.test.mjs`, `fs-server-actions.test.mjs`, `fs-session-cache.test.mjs`, `fs-data-export.test.mjs`, `fs-reference-migration.test.mjs`, `fs-browser.test.mjs`, and `scripts/lib/fs-browser-fixture.mjs`.

Existing fixture changes preserve the new quality gate: the press fixture explicitly creates a SYNTHETIC test-only master and independent passing result for its already-issued heat. Shared generic form browser fixtures supply the new approved-master read action. Access/route tests reflect intentional admin review/update without granting admin invitation creation. The old chemistry defect regression now seeds a historical invalid row instead of requiring the repaired recorder to accept invalid measurements. The NOV-9 test checks relative migration ordering rather than prohibiting every future migration.

Some edited files were already dirty. This report does not attribute their entire Git diff to this batch. Dependency/lockfile, older workflow modules, root PDFs and unrelated work remain user-owned.

## Verification and evidence

Logs and the six new phone/desktop screenshots are under `docs/evidence/FS_BATCH_1/`. Final results:

| Command/check | Result | Evidence |
| --- | --- | --- |
| `npm run lint` | PASS: zero errors; five pre-existing warnings. | `lint-release-final.log` |
| `npm run typecheck` | PASS. | `typecheck-release-final.log` |
| `npm test` | PASS: 3,430/3,430 tests; zero failures, cancellations or skips; 76 suites. Includes the configurator tests. | `full-tests-release-final.log` |
| `npm run build` | PASS: default Next.js production build, synthetic CI connection settings. | `build-release-verified.log` |
| `npm run test:replay` | PASS: 306/306 files, two baselines and 304 migrations. | `replay-complete.log` |
| `npm run test:postgres` | PASS on native PostgreSQL 17.12: full chain, schema contracts, actual-role and independent-session checks. | `postgres17-complete.log`, `postgres17-verification.json` |
| `npm audit --audit-level=high` | PASS: no high/critical findings; seven moderate development-tool advisories remain. | `dependency-audit.log` |
| Focused FS browser command | PASS: 6/6 at 375 and 1280 pixels; also passed in the complete suite. | `browser-second.log` |
| Focused release-guard regressions | PASS: 57/57 after the stricter released-heat condition. | `release-guard-regressions.log` |
| `npm run test:e2e:staging` | UNAVAILABLE: dedicated staging disabled/unconfigured; runner refused execution. | `staging-gate.log` |
| Replay target validation | PASS: six unsafe target URLs refused before a connection. | `replay-target-safety.log` |
| `git diff --check` | PASS; only existing Windows line-ending notices. | Local command result. |

The final sandboxed build repeat compiled and typechecked but hit a Windows EPERM creating generated .next output after the permission context changed. The same local build passed after automatic approval of filesystem access outside that sandbox; no application fix or remote write was involved. The failed attempt is retained in `build-release-final.log` and the successful repeat in `build-release-verified.log`.

All 331 pre-test original screenshot checksums were verified. The 131 screenshots changed by test generation were atomically restored to their original contents, including pre-existing dirty versions; regenerated copies remain in the task visualization directory. See `preserved-evidence-manifest.json`. This restored test side effects without discarding user code or evidence. The six new FS screenshots are retained. The native PostgreSQL task cluster was stopped.

The new browser checks execute the actual React forms and server action validation against replayed SQL with a synthetic session adapter, at 375 and 1280 pixels. They cover specification drafting, invalid bounds/recovery, measured failure, duplicate handling, staff access confirmation and unauthorized action refusal. They are not Supabase Auth/PostgREST/Storage tests or hosted UI acceptance.

Native PostgreSQL 17.12 uses portable official EDB binaries in the task visualization directory, isolated from the user's installed PostgreSQL 18. The archive SHA256 is `A2CD8A774389347B70BE7748AC4A37EF43CB6EE539C5FC3E85AE264B15E4A04C`. Platform Auth/Storage helpers are test stand-ins; RLS and functions run as real PostgreSQL roles. Synthetic two-company seeding temporarily bypasses seed-time triggers only, then exercises operational triggers normally. The native concurrency check observes two distinct waiting backends before releasing a barrier; both return the same chemistry ID.

The first full regression run found twelve failures, which were fixed: a lost partial-export warning, access expectation updates, chemistry/press fixture assumptions, shared browser fixtures, and an old migration whitelist. A later full run passed 3,429/3,430; its only failure was a migration-count snapshot race caused by adding the last migration while that run was in progress. A subsequent frozen run passed 3,430/3,430. Additional native trigger testing then found that legacy cast-stock rows needed an explicit released-heat check; that guard was added and 57/57 affected regressions passed. The final full run passes 3,430/3,430 against that final guard. Lint also identified a ref callback placement and reserved test variable names; those have been corrected without suppressing the rules.

The extended native fixture was corrected to include its charged source, available balance and the canonical calculated geometry; no production guard was disabled during the tested operations. Independent JavaScript arithmetic and PostgreSQL agree: the synthetic 7-inch diameter is 177.8 mm, theoretical weight rounds to 67.037 kg, an existing 80 percent fixture efficiency implies 83.796 kg charge, and 1 kg dross leaves 15.759 kg melt loss. These are test inputs, not approved factory standards. Native checks pass for permitted release/use, refusal before heat release and refusal after a failed retest.

The staging command refuses to run because dedicated staging enablement/credentials are absent. That refusal is an unavailable gate, not a passing end-to-end run. No test was redirected to production.

## Staging and release procedure

These are operator instructions, not actions performed by this batch.

1. Reconcile the older dirty codex/v1 checkout with current root work under the repository's two-checkout policy. Preserve the latest PDF/report and Autopilot implementation; review the actual owning changes before any merge/commit.
2. Establish a dedicated Supabase staging project and matching Vercel preview with role accounts. Reconcile hosted function bodies and migration history against repository files before any push: the observed production ledger uses `20261113211915` for batch 7 and `20261113192842` for batch 6, whereas repository file versions differ. Do not mark migrations applied based only on similar names.
3. From the reviewed repository and configured CLI, use `supabase migration list --remote=<staging-ref>` and `supabase db push --remote=<staging-ref> --dry-run`. Review the target, ledger and pending file list. Apply the reviewed files through the CLI from that repository only, then archive the actual ledger/schema evidence. No chunked SQL pasting or blanket history repair. These flags follow the current [Supabase CLI reference](https://supabase.com/docs/reference/cli/supabase-db-push).
4. Run the signed-in checklist below on staging. Enable the relevant Vercel system environment metadata so About can read `VERCEL_GIT_COMMIT_SHA` and `VERCEL_DEPLOYMENT_ID`; unavailable metadata must stay explicit. See [Vercel system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables).
5. After authorized deployment and acceptance, the owner reviews Settings About and records the current pairing with acceptance evidence. For future production promotion, use the reviewed repository CLI migration path and separately approved application deployment. This local report is not approval to promote.
6. Push the workflow only when authorized, observe a successful GitHub run, then configure main protection to require the `Release gate` check. FS-03 remains partial until that enforcement is verified.

### Signed-in/manual checklist still pending

- Owner/admin can review eligible staff, submit a reasoned change and see the resulting immutable audit; ordinary staff, inactive users and dealers cannot invoke access administration. An admin cannot invite or modify owner/admin access.
- Real sessions become suspended after deactivation; test refresh-token and browser-tab behavior, while remembering that global Auth logout is not yet implemented.
- Quality enters an actual approved standard; a different authorized person signs it. Test missing/current/stale specification, invalid percentages, a recorded failed test, independent passing approval and refused release/issue after failed retest.
- Test stock mapping absence, ambiguity, units, drift, partial issue and returns against counted packaging and the actual stores process. Approve reconciliation corrections separately; never infer physical stock from matching projections.
- Review every reported orphan and the maintenance parent mapping. Validate clean constraints after reviewed remediation.
- Test core/module/document exports, incomplete manifests, denied role and simulated audit outage; verify that blocked downloads do not expose data.
- Confirm About shows the actual preview build and ledger, mismatches are explicit, and owner approval refuses stale evidence. Exercise phone/tablet navigation and loading/error states in the actual app shell.
- Verify existing quotation conversion, dealer receipt, invoice/PDF/report and production workflows with independent signed-in sessions. Run the staging test command only against its dedicated target.
- Complete backup/restore acceptance, signed physical openings and the required parallel run before factory go-live.

## Remaining scope and next selection

This batch does not establish safe factory go-live. The stock ledger/mass balance, full user lifecycle, comprehensive policy matrix, remaining audit findings, hosted authentication/Storage/concurrency acceptance, backup restore, physical balances and UAT still require work. The root and development checkouts remain separate and dirty. No remote deployment or commit is claimed.

For the next run, revisit the four partial selected items and the external safety gates first. The next ten engineering candidates, in dependency order, are below; they are a new selection for a later run, not additional work implemented here. A dependent item becomes eligible only after its listed prerequisite is completed safely in that run. If an XL prerequisite remains partial, leave its dependent item deferred rather than padding the completion count.

| Candidate | Reason | Prerequisite |
| --- | --- | --- |
| FS-43 | Executable role/table/RPC/storage matrix protects later policy changes. | FS-90. |
| FS-89 | Remove remaining legacy browser writes, starting with privileged settings and dies. | Existing validated command architecture. |
| FS-42 | Restrict destructive history cascades and enforce reversal-based ledger corrections. | Inspect current financial/manufacturing dependencies. |
| FS-109 | Reconcile the two billet identities before extending stock/quality joins. | Authoritative mapping and reported unresolved lots. |
| FS-111 | Attach inspection/hold to physical stock and derived provenance. | Complete FS-109 reconciliation first. |
| FS-113 | Link production to actual order lines with split quantities. | Reviewed backfill of existing source links. |
| FS-114 | Link invoice quantities to packed bundles/lines and prevent overbilling. | Reviewed packed-line provenance. |
| FS-104 | Constrain statuses and share transition definitions. | FS-43 protects permissions during migration. |
| FS-103 | Consolidate policies and add justified high-volume indexes. | FS-43; measured usage before later unused-index removal. |
| FS-133 | Unify financial/weight arithmetic and rounding at shared boundaries. | Safety/quantity controls above take priority. |

## Final progress and Git state

Selected batch: ten selected, six newly IMPLEMENTED, four PARTIAL, zero BLOCKED, zero VERIFIED_EXISTING. Implemented: FS-04, FS-90, FS-93, FS-96, FS-112 and FS-136. Partial selected items: FS-03, FS-06, FS-08 and FS-116. The target of ten completed recommendations was not met; the incomplete work is retained with explicit blockers.

Across all 139 IDs: IMPLEMENTED 6; VERIFIED_EXISTING 0; PARTIAL 6; BLOCKED 3; SUPERSEDED 1; NOT_STARTED 123; IN_PROGRESS 0. The two additional PARTIAL entries are parent FS-01/FS-14, which received overlapping work but are not new completions. BLOCKED entries are FS-02/FS-05/FS-45. FS-119 is SUPERSEDED under FS-08. NOT_STARTED remains an acceptance inventory status, not a claim that existing modules were absent.

Final development branch/head remain codex/v1 at 3bd03b48246eba90ac7ea7d8d4720d2b899aceab with uncommitted changes. Commit references in the tracker are null because no batch commit was made. No fast-forward/main reconciliation was performed across the two divergent dirty checkouts. Root Autopilot/PDF/report work is preserved. No push, merge, hosted migration, production deployment or live Auth policy change occurred.
