# FS implementation log

## Batch 1 - 15 November 2026

Initial development commit: `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` on `codex/v1`.
Current root reference: `8bbfcb846e63133a19af34d0138da5360deed7f9` on `feat/autopilot-batch-8`.
Both checkouts contain pre-existing changes. No branch, worktree, remote, or hosted writes are authorized by this record.

Read all FS-01 through FS-139 from the original root `FABLE_SUGEGSTIONS.md`, including the corrections in sets three and four. No progress tracker existed in either checkout. The initial JSON inventory contains every ID without claiming older implementations as new. FS-119 is tracked under FS-08 and cannot be counted independently.

Hosted read-only baseline: project `pkawmdxtmsdgigsehcmb`, PostgreSQL 17; latest ledger entries `20261113211915` (Autopilot batch 7) and `20261113192842` (batch 6). Hosted versions differ from repository file names. No migrations were applied.

Selection and verifiable acceptance criteria were recorded in FS_PROGRESS.json before implementation. The ten selected IDs are FS-03, FS-04, FS-06, FS-08, FS-90, FS-93, FS-96, FS-112, FS-116 and FS-136.

### Implementation checkpoint

Implemented code covers CI gates, actual runtime/database release evidence, audited access commands, the audit trust boundary, request-scoped session caching, removal of inert automation UI, approved specification-driven chemistry, fifteen structural keys and packaging reconciliation. Six new migrations are listed in FS_BATCH_1_REPORT.md. No factory chemistry values are seeded.

The stock work is an incremental packaging stage and remains PARTIAL. The access work remains PARTIAL because invite resend/revoke, global logout, MFA reset, periodic review and the custom-role decision remain. FS-116 remains PARTIAL because maintenance_record_id has no canonical parent. FS-03 remains PARTIAL because its workflow is local and main protection is absent. These are not counted as complete to reach ten.

Review found that the current receipt command still invokes its old implementation internally. The final migration preserves that body as private.post_dealer_receipt and rewires the current command; it removes only the unused public quotation wrappers and obsolete public receipt name. Canonical receipt/quotation regressions passed afterward.

### Verification checkpoint

Baseline focused suite: 13/13 passed. Initial full run: 3,413/3,425 passed; twelve regressions/fixture assumptions were fixed, including the partial-export warning, access expectations and chemistry setup. Focused repaired groups passed 52/52 and 21/21. New form browser checks passed 6/6 at phone/desktop widths. Public RPC retirement regression group passed 43/43.

Native PostgreSQL 17.12 replay passed two baselines and all 304 migration files, with schema/security contracts. Fifteen staff roles, inactive and foreign-company identities produced 204 refused audit mutation attempts; anonymous insertion was refused. Two distinct blocked backends submitted one chemistry request and returned one result/one audit. A failed retest prevented release. The isolated task-owned cluster has been stopped.

The first candidate final run passed 3,429/3,430. Its sole failure was a count snapshot race when the last migration was added while that run was active; the subsequent full run freezes application/schema files. Final lint passes with five pre-existing warnings and zero errors; typecheck passes. Final full tests and build are still running/pending at this checkpoint.

Staging acceptance is unavailable: the staging runner refused disabled/unconfigured dedicated staging. No test was redirected to production. High-severity dependency audit passes with seven moderate development-tool advisories remaining. Hosted JWT/Storage, physical stock reconciliation, backup restore and factory UAT are not claimed.

FS-02, FS-05 and FS-45 record external blockers. FS-01 and FS-14 retain PARTIAL parent status for the work contributed by selected items; they are not separate new completions. The batch report and JSON contain the next ten conditional engineering candidates, but no next-batch implementation was started.

### Release-guard review

A frozen full run passed 3,430/3,430, and the default production build passed with synthetic CI connection settings. Extended native trigger testing then exposed an additional case: a legacy cast-stock billet could pass chemistry eligibility before its heat was formally released. The billet gate now also requires parent heat status ready/issued. The affected SQL/press/browser regressions passed 57/57. The native fixture was completed using valid source provenance and canonical calculated geometry, rather than weakening existing material/immutability guards.

Final native PostgreSQL verification passes both baselines, 304 migrations, the schema contracts, all 204 audit mutation refusals and two-backend retry behavior. It also proves permitted release/use, refusal for an unreleased heat and refusal after a failed retest. PGlite command replay passes 306/306 files. The full suite is repeating against this final stricter guard; the final close-out remains pending that run.

### Final close-out - 15 November 2026

The final full suite against the stricter guard passed 3,430/3,430 tests, with no failures, cancellations or skips. Lint passed with zero errors and five pre-existing warnings. Typecheck passed. The default production build passed with synthetic CI connection settings. A sandboxed final build repeat encountered EPERM creating .next output after a permission change; an automatically approved repeat of the same local build passed without application edits. Both replay engines and high-severity dependency audit pass; staging remains unavailable as documented.

Outcome for the ten selected IDs: IMPLEMENTED 6 (FS-04/90/93/96/112/136), PARTIAL 4 (FS-03/06/08/116), BLOCKED 0, VERIFIED_EXISTING 0. Global inventory: IMPLEMENTED 6, VERIFIED_EXISTING 0, PARTIAL 6, BLOCKED 3, SUPERSEDED 1, NOT_STARTED 123, IN_PROGRESS 0; total 139. Parent FS-01/14 partial work is not counted separately as new completion.

All 331 original screenshot checksums were verified and 131 regenerated files restored to their exact pre-test versions. The new FS evidence remains; regenerated older evidence is retained in the task visualization directory. The native task-owned PostgreSQL cluster is stopped. Both dirty checkouts and root PDF/report/Autopilot work are preserved.

Final codex/v1 HEAD is still 3bd03b48246eba90ac7ea7d8d4720d2b899aceab; work is uncommitted. No commit, branch/worktree creation, push, merge/fast-forward, hosted migration, live Auth configuration change or deployment occurred. Detailed selected-item status, commands, files, migration procedure, manual acceptance checklist and next ten conditional candidates are in FS_BATCH_1_REPORT.md and FS_PROGRESS.json.

## Batch 2 - 15 November 2026

Initial development HEAD remains `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` on `codex/v1`. Root reference at selection was `2833cc0390774638cbde40d8137710f9b4f223ec` on `feat/autopilot-batch-9`; root advanced independently to `71a17b1bce853707f62106ae71128080b9f5eb8f` during verification. No root changes were written or incorporated by this batch. Both dirty checkouts, the newer PDF/report implementation and concurrent Autopilot work are preserved.

All 139 existing IDs and batch 1 results were retained. Complete source recommendations and relevant instructions/documentation were reconciled before selecting FS-06, FS-08, FS-42, FS-43, FS-89, FS-109, FS-113, FS-114, FS-115 and FS-133. Baseline foundation/reference/action checks passed 28/28. Acceptance and coherent stages were recorded in `FS_BATCH_2_PLAN.md` before implementation.

Eight new migrations add business-history restrictions and immutable reversal facts; generated invoice packed keys; audited die/flag commands; exact production-line keys; invitation/access review lifecycle; central inventory movement capture; exact billet identity reconciliation and serialized laboratory holds; and independent manual weighing evidence. Existing canonical quantity, invoice parity, chemistry and source-document contracts are reused. No physical opening, specification, tolerance or equipment value is invented.

User workflows include the owner quarterly review, invitation consequence review, die creation, canonical enterprise access, paginated central-stock reconciliation, searchable exact physical-lot mapping and evidence on production/dispatch/invoice details. The existing signed-in server and company/database protections remain. The formatter migration touched 180 expressions in 55 UI files; remaining formula/formatter scope is explicitly incomplete.

The first full suite passed 3,449/3,456. All seven failures were investigated: cutover deletion conflicted with preserved history; a tooling fixture bypassed payment reversal; two weighing tests lacked independent manual approval; a credit-note fixture lacked new invoice source keys; a legacy source link blocked scheduling-only edits; and an enterprise source assertion expected the retired direct editor. Supported reversal/reload paths now retain business history and cutover source evidence. Finance/weighing fixtures use real commands and source keys. Scheduling remains usable when an old unresolved identity is unchanged. Focused compatibility and final history/access reruns pass.

Lint passes with zero errors and five existing warnings; typecheck and the default production build pass. The high-severity npm audit passes with seven existing moderate development-tool advisories. PGlite replays all two baselines and 312 migrations. Native PostgreSQL 17.12 replays the same 314 files and passes schema/security contracts, 204 foundation audit refusals, 1,054 batch-2 mutation refusals across 15 roles/17 identities, 68 RPC checks and 68 seeded row-visibility checks. Distinct concurrent backends produce one die/one audit on an identical request. A pending laboratory failure serializes with physical allocation and prevents it after commit. The native owned cluster stopped; earlier sandbox test sessions were canceled and no remaining owned process was found.

New browser/action checks pass 12/12: eight actual React/SQL scenarios at 375/1280px and four server-action tests. Roster signing/stale review, invitation revocation, independent manual approval and real lot search/mapping all run through their actions and replayed SQL. Sessions use synthetic adapters and mail is mocked; no real recipient was contacted. The final complete application suite remains in progress at this checkpoint, with no new failures reported.

Hosted read-only catalog checks show AlExMS PostgreSQL 17.6 with Autopilot batch 8 (`20261114213606`) and no hosted FS foundation, stock movement table or packed-line key. No hosted write occurred. Dedicated staging is unavailable: its runner refuses disabled/unconfigured staging. Hosted Auth/JWT/Storage, instruments, signed physical reconciliation and factory UAT are not claimed. Any release needs a combined root/hosted-ledger reconciliation first.

Current selected outcome: IMPLEMENTED locally 2 (FS-42/114), PARTIAL 8, BLOCKED 0, VERIFIED_EXISTING 0. Global inventory: IMPLEMENTED 8, VERIFIED_EXISTING 0, PARTIAL 12, BLOCKED 3, SUPERSEDED 1, NOT_STARTED 115, IN_PROGRESS 0; total 139. The target of ten complete recommendations is not met. Remaining browser writes, complete stock authority, billet retirement, many-line output attribution, full permission/Storage coverage, session/MFA controls, scrap/document-weight integration and remaining formula extraction are recorded rather than hidden behind success claims.

The next ten conditional engineering candidates are FS-89, FS-06, FS-109, FS-08, FS-43, FS-113, FS-115, FS-116, FS-117 and FS-133. Full closure depends on each recorded acceptance gate. FS-111/110/139 remain deferred behind prerequisites. No next-batch implementation was started. Exact files, tests, database/security behavior, application/rollback precautions and operator acceptance are in `FS_BATCH_2_REPORT.md`, `FS_BATCH_2_RESULTS.json` and the retained tracker history.

### Final batch 2 close-out

The final complete suite passed 3,458/3,458 tests with no failures, cancellations or skips. The final PGlite repeat passed 314/314 files after the compatibility changes; native PostgreSQL, build, typecheck, lint, dependency and browser/action results above remain passing. Dedicated staging remains unavailable. All 337 original evidence-image hashes were verified; 136 regenerated images were restored, with generated copies retained outside the repository. The new batch-2 screenshots remain. Tracked diff whitespace checks pass. The final JSON retains both batch histories and records two local implementations, eight partials and every remaining acceptance gate. Development HEAD is unchanged and no commit, push, merge, hosted migration, Auth change or deployment was performed.

## Authorized hosted application - 17 November 2026

The user authorized Autopilot Batch 9 and every FS migration from this work to be applied through Supabase MCP. All fifteen requested migrations are now recorded on AlExMS (`pkawmdxtmsdgigsehcmb`): six foundation files, eight FS Batch 2 files and Autopilot Batch 9. The ledger increased from 288 to 303 entries. Later Autopilot and FS batch files appearing in the shared checkouts were excluded. Original migration payloads were preserved and recorded by SHA-256.

The user requested retrying Batch 9 after the other migrations. That order passed the 324-file combined replay and the final 49/49 SQL tests. Actual PostgreSQL 17.12 tests also verified the combined schema, role matrix and independent-session races. Expired confirmation requests did not execute; successful requests used Supabase's existing confirmation process. No alternative connection was used to bypass approval.

Hosted checks verified all 99 affected function definitions (97 body hashes and two token-equivalent cutover bodies), all 32 new public tables with RLS/no direct client DML, zero business-history cascades and the intended generated packed-line keys and privilege closures. The chemistry FK retains its authored NOT VALID stage; the table has zero rows and zero orphan links. Existing advisor findings remain recorded. New scheduled jobs are registered in the existing active cron framework; their later scheduled execution is not claimed.

Earlier notes saying migrations were local-only describe the original implementation close-out. The current hosted-state authority is `docs/implementation/SUPABASE_BATCH9_FS_APPLY_2026-11-17.md` and `docs/evidence/SUPABASE_BATCH9_FS_APPLY/hosted-apply-receipt.json`. Partial feature parents, physical/factory acceptance, hosted Auth/JWT/Storage acceptance and frontend/server deployment remain separate. No Git commit, push, merge, Auth configuration change or frontend deployment was performed by this operation.

Final hosted-apply verification: all fifteen requested entries remain present in a fresh MCP ledger read (303 entries in total; Autopilot Batch 9 version `20261117140332`). The complete shared-checkout suite passed 3,475/3,475 with no failures, cancellations or skips; the combined-source SQL suite passed 49/49. All 345 original evidence-image hashes were verified and 141 regenerated images restored. Lint and verification-tool lint passed. The application build compiled then failed TypeScript at `lib/validations/nitriding.ts:4`, an unrelated untracked shared file this operation did not edit; the earlier typecheck result predates that source state. This application issue does not change the successful database migration receipt, and no frontend deployment was attempted.

The final standalone `npm run typecheck` repeat completed with exit 0 (`typecheck-current.log`). The earlier build attempt remains recorded as failed; no successful build repeat is claimed. Database migration application and hosted verification are complete.

## Batch 3 - 17 November 2026

Selected FS-06, 08, 43, 89, 109, 113, 115, 116, 117 and 133. Acceptance and dependency order: FS_BATCH_3_PLAN.md. Implementation evidence, exact files, tests and unresolved parent scope: FS_BATCH_3_RESULTS.json. No full parent completion is claimed: 0 IMPLEMENTED, 10 PARTIAL, 0 BLOCKED and 0 VERIFIED_EXISTING in this batch. Previous batch histories and the concurrently updated hosted migration receipt remain intact. Final quality-gate close-out follows in FS_BATCH_3_REPORT.md.

### Final batch 3 close-out

The final complete suite passes 3476/3476 tests with zero failures, skips or cancellations. Native PostgreSQL 17.12 replay, schema/security contracts and independent-session retry/credential/mapping races pass. The Storage matrix executes 306 checks over 17 identities and three private buckets. Lint passes with six existing warnings; typecheck and the final webpack production build pass. The default Turbopack CSS-worker build fails and dedicated staging is unavailable; neither is relabelled as a pass. All 345 original evidence-image hashes are verified, with regenerated images retained outside the repository. The owned native cluster is stopped. Approved read-only hosted metadata confirms the last ledger is Autopilot batch 9 and checked batch-3 objects are absent; no hosted mutation or deployment occurred. Development HEAD remains 3bd03b48246eba90ac7ea7d8d4720d2b899aceab; unrelated root evolution and prior hosted receipts are preserved. Selected outcome: 0 IMPLEMENTED, 10 PARTIAL, 0 BLOCKED, 0 VERIFIED_EXISTING. Global counts: {"IMPLEMENTED":8,"VERIFIED_EXISTING":0,"PARTIAL":13,"BLOCKED":3,"SUPERSEDED":1,"NOT_STARTED":114,"IN_PROGRESS":0}. Exact gate evidence, fingerprints and limits: docs/evidence/FS_BATCH_3/final-quality.json.

## Batch 4 - 18 November 2026

Advanced FS-06, 08, 43, 89, 109, 113, 115, 116, 117 and 133 in the existing `codex/v1` checkout. All ten items remain PARTIAL. The batch adds atomic company configuration saves, stronger access-review evidence, physical and structural reconciliation, receipt-specific weighing and consistent receipt arithmetic. Three local migrations, the ten per-item results and the remaining acceptance conditions are recorded in `FS_BATCH_4_REPORT.md` and `FS_BATCH_4_RESULTS.json`.

The full suite passed 3,485 checks. Lint, typecheck, the default production build, PGlite and native PostgreSQL passed. The combined history replayed 335 migrations and passed all seven Batch 4 checks, including the second-person stock correction path. The production-only dependency audit reported zero findings. The full audit reported 14 high and six moderate findings in the existing development tree. Authenticated staging is disabled.

The prior Phase 4 receipt's two SHA-256 transcription errors were corrected from the original apply record. The active root checkout and Claude's Phase 5 work were preserved. The batch remains local, and Git HEAD is `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. The tracker still contains 139 items with all previous batch evidence retained.

## Batch 5 - 19 November 2026

Selected FS-03, 08, 43, 89, 108, 109, 113, 116, 117 and 133. FS-116 is implemented locally. The other nine items advanced and remain partial. Breakdown writes now post the maintenance record, expense and spare issue together. Approved physical counts correct spare stock with an append-only decision and movement. The reference registry covers document sources, and a shared job commitment calculation also guards order-line edits.

Native PostgreSQL 17.12 replayed both baselines and 327 migrations. Its maintenance checks verified exact-once retry behavior, the expense source key, and independent count approval. The combined Phase 4 and development history replayed 342 migrations and passed 17 focused checks. All 22 focused checks in the root Phase 4 work also passed. The tracker records five root items as verified existing and five as partial, separately from the selected batch.

Current counts across all 139 items are 9 implemented, 5 verified existing, 18 partial, 3 blocked, 1 superseded and 103 not started. The development worktree is detached at `3bd03b4` with local changes. The release, migration and remaining acceptance details are in `FS_BATCH_5_REPORT.md` and `FS_BATCH_5_RESULTS.json`.

### Final batch 5 verification

The final suite passed 3,491 of 3,492 checks. The inherited NOV batch 10 browser case hit a Windows screenshot write error in the OneDrive checkout. All six checks in that file passed when rerun with screenshots outside OneDrive. Both Batch 5 maintenance browser cases passed. Lint finished with zero errors and six existing warnings. Typecheck and the Turbopack production build passed. The standalone PGlite replay applied 329 of 329 files. Native PostgreSQL and the combined-history checks remained green.

The final verification compared 765 original evidence and build files and restored the 135 files regenerated during the run. The generated copies and exact test outputs are retained outside the checkout. The production dependency audit reported zero findings. The full audit reported 14 high and six moderate development advisories. Signed-in staging is disabled, and the branch requires configuration to enforce the release gate.

### Batch 5 attachment follow-through

The die and profile document form and the dispatch proof control now register private files through an audited command. The database checks the source record and uploaded object's owner, size and declared type. Browser recovery reuses the same upload and record after a lost response. The unused automation editor was removed following the prior database privilege closure. These changes retire five more inventory entries, leaving 18 direct table writes across nine files.

The focused follow-through passed 55 checks. The 375 px profile case recovered after the registration response was dropped, using one upload and one audit entry. The 1,280 px dispatch case registered proof under the dispatch operator's identity. Native PostgreSQL 17.12 replayed 328 migrations, passed the expanded role matrix and confirmed one document and one audit entry after two overlapping requests. The combined 343-migration history passed 11 focused checks. The full application repeat is in progress. All ten selected recommendations retain their current status.

A read-only AlExMS catalog check identified the private bucket's omitted CAD content types before release. The local command migration and upload validation now use the registered DXF and DWG media types. A historical role-matrix test still expected the previous number of cases, so its assertion now verifies that all declared cases run and retains the larger minimum coverage. Final verification will use the updated migration fingerprint.

### Settled Batch 5 checkpoint

The full suite passed 3,495 of 3,495 tests across 379 test files. All 2,043 fingerprinted source and configuration files matched at start and finish. Lint, typecheck and the production build passed. Standalone PGlite applied 330 of 330 files, native PostgreSQL replayed two baselines and 328 migrations, and the combined 343-migration replay passed all 11 checks. Actual Storage uploads and signed-in staging remain pending.

The preservation check verified 765 original files and restored 123 regenerated files. The development checkout remains detached at `3bd03b4`. The root advanced independently to `a9bbaa1`. The selected outcome remains one locally implemented recommendation and nine partial recommendations. The full ten-recommendation goal remains active.

### Energy and profitability write boundaries

Energy sources, readings and rate changes now use one authorized command. It derives charges from decimal inputs and preserves the expense approval lock. The profitability dashboard acknowledges alerts through a company-scoped command that records one audit on the first success. The lint inventory now contains 12 writes across seven files. The local source migrations are `20261119150800` and `20261119150900`.

The baseline recorded 25 passing regressions and the expected missing energy command. Browser coverage passed at 375 and 1,280 px after the fixture was corrected to return date-only values. Final scoped verification passed 43/43. The recorded hosted and local migration history replayed 345 migrations and passed its four cases. The final full suite and native PostgreSQL verification are running.

The final application suite passed 3,500 of 3,500 tests across 383 files. Lint, typecheck and the Turbopack production build passed. Standalone PGlite replay applied all 332 files. Native PostgreSQL 17.12 replayed two baselines and 330 migrations, denied 1,734 direct mutations, and confirmed one reading, expense and audit entry after overlapping meter saves. Repeated profitability acknowledgement retained one audit entry. The source and configuration manifest matched across all 2,052 files. The preservation pass checked 765 originals and restored 121 regenerated files, with the generated copies retained in the evidence directory.

Batch 5 remains one locally implemented recommendation and nine partial recommendations. Twelve browser table writes remain across seven files. The new commands are local. Dedicated staging authentication, actual Storage uploads and factory reconciliation remain pending. The detached development worktree is at `3bd03b4` with local changes.

### Quotation, WhatsApp and saved reports

Moved five browser mutations to audited commands. Analysis and quotation draft writes share one transaction and recover a committed request. Status changes use the displayed state and leave converted records protected. WhatsApp templates are draft, new triggers stay paused, and manual logs validate their sources. Saved-report writes derive ownership and validate the definition under the existing visibility rules. Payment and outbound message links extend the reference registry and Data Health.

The original schema lacked all three new write paths. The campaign template control gained an explicit label after the first browser case timed out. The old report test expected the browser to send the creator and was replaced by role and database evidence. The final 59 focused checks passed. Seven direct writes remain across four files. The hosted catalog retained the old grants. Native concurrency, combined history and full application verification are running.

### Catalog and drawing follow-through, 20 November 2026

The commercial stage passed native PostgreSQL, combined replay, standalone replay, lint, typecheck and build. The user paused its full suite after 2,186 top-level checks were recorded. The log retained no full-suite exit receipt. All 2,059 source fingerprints matched at recovery. The preservation check verified 765 originals and restored 125 generated files.

Audited commands now own profile and branch creation, their CSV imports, and technical drawing registration. SQL commits catalog rows and job completion together. Retrying the same import resumes the original job. Drawing registration checks the stored file and linked record and allocates a company-scoped number under lock. Four direct writes remain across two files.

The initial browser run exposed blank optional profile measurements being parsed as zero. After correcting the schema, all four workflows passed in Chromium. Both focused PGlite cases passed. The local full application, native PostgreSQL and combined replay gates are running. Eleven existing Batch 5 migrations and two new local migrations are listed with checksums in the batch results. The ten selected statuses are unchanged.

Native PostgreSQL passed replay, schema contracts, the role matrix and independent-session checks. Lint, build, typecheck, standalone replay and the 349-migration combined replay passed. The first full run exposed one older HSN fixture using the removed direct profile grant. Switching it to the audited command preserved the HSN assertions and passed all 25 tests in that file. The corrected source fingerprint differs by that test file only. The full application repeat remains pending.

The first full suite closed with 3,512 of 3,513 checks passing. The corrected repeat is running across 388 files. The Docker availability check returned no local engine, and authenticated staging is disabled.

The corrected full suite passed all 3,513 checks across 388 files. All 2,077 source and configuration fingerprints matched. The preservation check verified 765 originals and restored 127 generated files. The local PostgreSQL instance stopped after replay and concurrency checks. Batch 5 retains one local implementation and nine partial recommendations. The catalog and drawing migrations remain local alongside the updated application paths.

## Batch 6 - 22 November 2026

Selected FS-03, FS-06, FS-08, FS-43, FS-89, FS-108, FS-109, FS-113, FS-117 and FS-133. The detached development checkout remains at `3bd03b4`. The separate root and its existing changes are preserved.

The browser-write lint exception list falls from four entries to zero. Manual task and notification commands derive identity, audit results and recover committed retries. The notice for an invitation stays with its creator. Factory-only dealer comments stay internal. The generic operations saver preserves newer packaging stock during metadata edits and compares the observed balance for deliberate adjustments.

Production stock and direct packing carry verified single-line job allocation keys. Stores can use an existing accepted receipt certificate and verified billet length to reconcile a purchased physical lot. The exact receipt calculator rounds at the established paise boundaries. Combined replay passed all three Batch 6 SQL cases across 352 migrations. The application build and the two-width enterprise browser workflow passed. Final full-suite and native checks are in progress.

All ten selected parent recommendations remain partial. The [Batch 6 report](FS_BATCH_6_REPORT.md) lists the precise remaining acceptance conditions. Signed-in staging is disabled. Read-only hosted inspection confirmed that the Batch 6 columns and task command were absent. No hosted migration or deployment was performed.

## Batch 7 - 23 November 2026

Selected FS-08, FS-43, FS-89, FS-98, FS-108, FS-109, FS-113, FS-117, FS-129 and FS-133. Two recommendations are implemented locally. Eight remain partial. The [Batch 7 report](FS_BATCH_7_REPORT.md) records the acceptance criteria and next ten candidates.

The two migrations introduce audited planning and measured output for compatible order lines in one press run. The exact allocation follows whole-run quality and packaging release through a physical bundle, dispatch and invoice draft. The production, finishing, delivery and scanner controls display the consequence before submitting. The job and manifest show the permitted production, sales and billet references.

Lint, typecheck, Turbopack build, standalone PGlite, the 354-migration combined replay and native PostgreSQL passed. PostgreSQL verified one completion and audit and one exact-line dispatch in overlapping sessions. The final application suite completed 394 files with 3,525 of 3,528 checks passing. Both browser startup failures passed focused reruns at the two widths. Replacing the old invoice source assertion with a packed-weight calculation test passed all 11 checks across the two invoice files. The application snapshot and final checkout differ only in that test. Signed-in staging is disabled.

The development work remains local and uncommitted at detached baseline `3bd03b4`. Local `main` is 25 commits ahead of the baseline, and hosted release and operator acceptance remain pending.

### Batch 7 follow-through

The same ten recommendations now include three local implementations and seven partials. FS-129 joins customer, order, production, dispatch, invoice, profile and die records with exact keys and role-scoped reads. Invoice goods lines open the matching bundle, and authorized dispatch viewers can follow its producing run and recorded billet sources.

`20261123122000_fs_shared_dispatch_release.sql` preserves three-decimal inspection weights. Dispatch preparation, tag capture and packing now agree on whole-run release. The save action and review use rounded bundle observations for dispatch totals while retaining the existing submission payload. The SQL workflow verifies an actual packaging issue against reconciled central inventory, then records a tagged shipment and invoice at the measured weight.

Final lint, typecheck and Turbopack build passed. PGlite applied 342 files, the recorded combined replay ran 355 migrations, and the focused application and existing dispatch-browser checks passed 69 and 33 checks respectively. Signed-in staging remains unavailable. The [Batch 7 report](FS_BATCH_7_REPORT.md) records the migration, operator checks and next eligible work.

PostgreSQL 17.12 verified overlapping completion, tag preparation and dispatch after a fresh replay. The hosted schema check found no Batch 7 migrations and the older two-decimal QC field. The development checkout remains detached at `3bd03b4`.

The final `npm test` passed all 3,534 tests across 395 files, with zero failures, skips or cancellations. The test copy matched 2,073 application, test, migration and configuration files. An earlier copy omitted installed font files required by browser fixtures. The six affected cases passed in the final run after adding those assets.

### Physical billet laboratory stage, 24 November 2026

Laboratory requests can now start on an exact cast heat or purchased billet lot. The existing reviewed command owns confirmation, custody, results, retests and Quality disposition. A confirmed hold reaches allocation, issue, consumption and the linked press tap. Reconciled receipts show the actual lot. The hold changes eligibility while the measured stock and existing movement ledger continue to account for the same physical material.

The focused database tests verify the 65.670 kg debit, held issue and push, idempotent retry, supplier receipt certificate reversal and continued access to legacy records. The browser workflow passes at both widths and the role matrix now includes laboratory tables and the new reader. The [Batch 7 report](FS_BATCH_7_REPORT.md) lists the operator checks and the remaining canonical receipt and reconciliation work.

The broad suite passed 3,535 of 3,536 tests across 396 files. Its one failure caught a changed message on the legacy laboratory path. The exact wording was restored, then 12 standalone, 11 combined-history and seven specialist browser tests passed on the corrected migration. The production webpack build generated 266 static pages. The default Turbopack builder's CSS worker exited before connecting.

The corrected migration also passed full native PostgreSQL 17.12 verification. Independent sessions refused the competing allocation during confirmation and after the hold committed. Cancelling the untested request allowed one allocation and returned the stored requirement ID. The disposable cluster shut down.

### Measured purchased billet receipts, 24 November 2026

The existing Assurance command now records a certificate-backed physical receipt. Stores enters the supplier heat, receipt lot label, dimensions and the measured weight of each billet. Confirmation derives the supplier from the purchase order and posts the actual billets to the existing ledger in the same transaction as the release and audit. The generated Foundry lot number is retained alongside the entered label, and the receipt and lot can be traced in both directions.

The 32 focused checks, both Chromium widths, standalone replay and 14 combined-history cases passed. The [Batch 7 report](FS_BATCH_7_REPORT.md) records the workflow, the cut-over dependencies and the verification scope.

Native PostgreSQL 17.12 replayed 342 migrations after the two baselines. Competing Stores sessions confirmed one certified receipt and one 65.670 kg stock movement. The laboratory and allocation sessions used that same lot. The disposable database shut down.

Lint, typecheck and the default Turbopack build passed. The build generated all 266 static pages. The staging command reported that signed-in acceptance is disabled.

The first receipt-stage full run passed 3,537 of 3,540 checks. The expanded role fixture and two payment and invoice cases shared a PGlite instance. The two cases hit its stack limit and their parent was marked failed. Giving the role matrix its own database preserved all assertions and restored all 13 results in the affected file using the same replay template.

The corrected receipt-stage snapshot passed all 3,540 tests across 397 files. Its 2,140 inputs matched the checkout at launch.

### Signed physical billet counts, 24 November 2026

The billet cut-over section now records signed evidence against exact, measured physical pieces. The upload requires a unique code per line, and sign-off verifies each weight against the stores ledger through the cut-over date and again at confirmation. Reversal archives the signed reference. The reconciliation screen shows the signed weight and date alongside the current ledger balance.

The 26 focused SQL checks, both Chromium widths, standalone PGlite replay and the combined AP-007 replay passed. Real signed counts and historical aggregate mappings remain open. The [Batch 7 report](FS_BATCH_7_REPORT.md) contains the operator workflow and remaining migration dependencies.

Native PostgreSQL 17.12 replayed 343 migrations after the two baselines. Stores received a 65.670 kg billet, signed and reversed its opening count, and carried the same physical record through laboratory hold and allocation. The count did not create a stock movement and the disposable instance shut down.

Lint, TypeScript and the default production build passed on the signed-count runtime source. The build generated all 266 static pages.

The final signed-count snapshot passed all 3,540 tests across 397 files. All 2,142 test inputs matched the development worktree. Signed-in staging and factory acceptance remain open.

### Physical stock and historical billets, 24 November 2026

The dashboard and purchasing plan now use the physical billet ledger. Holds and allocations remove weight from purchasing coverage while stores retains it. The purchasing record reports exact eligible lot weights and records how much covers orders and safety stock. Missing temper and unmapped historical lots remain visible.

New receipt releases and billet lab requests use physical lots. Existing receipt outcomes and lab retests still work. The aggregate table moved into the private schema and the public name now serves a tenant-scoped, read-only view. An upgrade test preserved the original row, table identity and all three dependent keys. Existing historical correction commands retain their role checks and use the original storage relation.

Standalone replay applied all 347 files, 52 focused archive checks passed, and 12 relevant cases passed on the 360-migration combined history. Chromium verified stock, purchasing and the physical lot form at both widths. Lint, TypeScript and the default production build passed. The [Batch 7 report](FS_BATCH_7_REPORT.md) records the workflows, checks and remaining factory evidence.

Native PostgreSQL 17.12 applied two baselines and 345 migrations and passed the role, Storage, concurrent receipt and lab hold checks. Its stores and purchasing readers agreed at each state change for the 65.670 kg receipt. The server shut down. AlExMS still exposes the original table and reports zero legacy lots, receipt links and lab links. The hosted schema has neither local migration.

Both stock-reader and archive snapshots passed all 3,545 tests across 397 files. The final archive run had zero failures, skips and cancellations. Its 2,245 capture inputs matched the development checkout, and all 2,118 application, migration, test and configuration files still matched at closeout.

## Batch 8 - 24 November 2026

Selected FS-111, FS-110, FS-17, FS-08, FS-89, FS-43, FS-108, FS-117, FS-118 and FS-139 for the inspection-to-dispatch workflow. The exact stock batch and measured quantity now determine what the inspection can release. The command captures the signed-in staff member, approved plan revision, producing job, die, press and known consumed billet issues. An in-process failure can be resolved through the original plan's linked retest. Dispatch checks the current hold when reviewing a source, tagging a bundle and activating a manifest.

The dispatch detail and Data Health page report bundle-to-heat evidence and identify missing links. The batch stays in the detached development checkout. Hosted AlExMS lacks the new functions and the checked Batch 7 prerequisites. The [Batch 8 report](FS_BATCH_8_REPORT.md) records the acceptance scope, execution instructions and remaining work.

The exact stock inspection recommendation, FS-111, is implemented locally. The nine related recommendations have verified work in this batch and remain partial. Focused behavior and access tests, the 375 px and 1280 px Chromium fixtures, lint, TypeScript and the default production build passed. PGlite and PostgreSQL 17.12 applied all 350 files. Independent database sessions verified that concurrent reservation and hold activity left one inspection and no duplicate stock movement.

The first full suite passed 3,547 of 3,554 checks. The corrected suite on 25 November passed all seven checks that had failed in the first run and finished with 3,546 of 3,554 passing. The eight failures were in the existing receipt workflow during the mismatch between the database session date and IST. All eight checks also passed before the date rollover in the first run.

The 37-check receipt SQL and Chromium rerun passed once the dates agreed. The underlying receipt guard still compares against the session date. Final lint reported zero errors and five existing warnings. The closeout verified 2,113 matching application, migration, test and configuration inputs and recorded the full outcomes in the tracker. Signed-in staging and factory acceptance remain open.

## Batch 9 - 25 November 2026

The finished-stock ledger records kilograms, pieces, metres and custody. Warehouse transfers post both positions. Finishing keeps accepted, rejected and outstanding vendor quantities separate and ties direct packing to the actual receipt. Count sign-off and foundry entry use audited commands and company-scoped staff. The existing nightly job catalog now schedules connection health and the owner can review its history in Data Health.

The [Batch 9 report](FS_BATCH_9_REPORT.md) records the ten selected recommendations, local acceptance and remaining parent requirements. Verification uses disposable PostgreSQL and loopback Chromium at the user's direction.

## Batch 10 - 25 November 2026

Signed opening count review, shared-run finishing allocation, accepted lot dimensions, weighed scrap movements, metal balance and bidirectional trace feed the existing nightly Data Health workflow. The [Batch 10 report](FS_BATCH_10_REPORT.md) records local verification with native PostgreSQL and signed-in Supabase and identifies the remaining plant evidence and integration work.

## Performance and assisted work - 26 November 2026

Five assistant modes use the same company records and review forms as the rest of the app. Indexed lists and the Orders aggregate were exercised on a synthetic five-year workload. Narrow projections, deferred JavaScript and tagged master reads connect the assisted and manual paths. The [workstream report](FS_PERFORMANCE_ASSISTED_WORK_REPORT.md) records the local acceptance, screenshots and remaining catalogue items.

## Dealer, customer and export service - 28 November 2026

FS-23, FS-32, FS-69, FS-85 and FS-128 share sales and customer identities across scoped dealer stock and pricing, customer approvals and complaints, private documents, customer integrations and keyed tender and export records. The [workstream report](FS_CUSTOMER_SERVICE_REPORT.md) records the implementation, local verification and rollout dependencies.
