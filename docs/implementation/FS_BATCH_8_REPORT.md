# FABLE Batch 8

Work began on 24 November 2026 and the final full suite ran on 25 November 2026. The catalogue defines roadmap phases 0 through 5. Phase 8 is the eighth implementation batch. Work is in the designated `.worktrees/codex-v1` checkout at detached commit `3bd03b48246eba90ac7ea7d8d4720d2b899aceab`. The source is the root `FABLE_SUGEGSTIONS.md`, SHA-256 `C7A64D529734A139BE1CB29C2DA452653AA823AC63271A101DB348FC60D3B3F6`.

## Selected recommendations

The batch follows one workflow from inspection evidence to permission to reserve or ship. Batch 7 supplies the physical billet issues and production packing keys. The work uses those keys and records missing legacy evidence without inferring batch identity from a printed label.

Selected 10 recommendations. One is implemented locally and nine remain partial. This batch added zero blocked or verified-existing classifications.

Across all 139 recommendations, the [progress tracker](FS_PROGRESS.json) records 13 implemented, 5 verified existing, 21 partial, 3 blocked, 1 superseded and 96 not started.

| FS | Final status | Gap and change | Acceptance evidence and remaining work |
| --- | --- | --- | --- |
| FS-111 | Implemented locally | The generic form tried to save a column absent from the inspection table. Stock QC kept a separate unkeyed decision. `save_quality_inspection` now records the exact stock batch, the inspector's staff key, the producing job, press and die where known, and the linked consumed billet issues with cast or supplier lot keys. Batch QC projects the decision to stock and rechecks it at reservation and dispatch. | The focused cases cover exact and sibling batches, stale saves, measured kilograms, a held reservation, dispatch, and recorded versus unconsumed billet issues. Historical rows with unavailable evidence retain their original values. Independent partial QC release from a shared press run still requires per-line physical lot allocation. |
| FS-110 | Partial | In-process failures, external lab decisions, final QC and plan observations were read separately. The production timeline reads `get_job_quality_evidence`. `start_quality_sample_retest` links a retest to the failed sample and uses its original plan. | Tests cover missing samples, failed and waived retests, a passing retest and an independent laboratory hold. Moving the remaining lab and sampling writers to a common result model stays open. |
| FS-17 | Partial | A pending inspection could be evaluated against a newer plan than the one originally selected. The new save command pins the approved revision. The existing observation workflow must complete before approval. | SQL verifies plan supersession between draft and approval and refuses approval with missing readings. Production drawings, signed specifications, instrument coverage and certificate generation remain open. |
| FS-08 | Partial | An already-active reservation or prepared bundle could retain a held source. Stock decisions and their projection are atomic. Reservation, preparation and dispatch recheck current evidence. | Tests compare exact on-hand weight and consumption rows before and after a hold. The append-only ledger for finished-stock production, cutting and transfers and signed opening reconciliation remain open. |
| FS-89 | Partial | `save_quality_inspection` uses the existing audit and plan guards. The migration revokes authenticated direct writes on the inspection table and preserves the guarded stock disposition contract. | Tests cover direct write refusal, replay with the same request, conflicting observations and an independent stock-reservation session. Remaining legacy operations tables need their own migration and grant closure. |
| FS-43 | Partial | Added scoped inspection, retest and evidence permissions and kept the batch and actor foreign keys company-scoped. | SQL covers stock observers and writers, quality and owner, dispatch preview, dealer, inactive and foreign roles. The full signed-in JWT, Storage and cross-module role matrix remains open. |
| FS-108 | Partial | Added behavioral SQL, browser and native concurrency cases through the inspection, stock and dispatch workflow. | Local checks are recorded below. The remaining source-only tests and full signed-in staging fixture are open. |
| FS-117 | Partial | The entity registry now resolves keyed stock batches, press samples and lab requests. Quality source links use the registry and the reader's route permissions. | The production timeline resolves its authoring records through the existing links. Other polymorphic producers and scheduled orphan checks remain open. |
| FS-118 | Partial | New inspection writes derive the inspector's staff ID from the session and retain the display name captured at the time. | The SQL checks preserve the original inspector on drafts and capture the deciding actor on disposition. Wider identity migration remains open. |
| FS-139 | Partial | `get_dispatch_heat_trace` scores each manifest bundle and names missing links. `get_monthly_dispatch_heat_trace` shows the average of scored dispatches for three IST calendar months, with unscored manifests counted separately. | The trace uses consumed physical issues and a keyed heat with approved chemistry or an accepted supplier certificate. Nightly snapshots, ledger reconciliation and remaining generic link checks remain open. |

## Workflow and deployment

1. In **Quality**, add an inspection from a completed production job or choose a finished-stock batch. For existing stock, **Inventory > Stock Balances** links to the batch's inspection history and opens the pending inspection when present.
2. Save the pending inspection. For a stock batch the full current measured kilograms are required. The stock stays on hold while the pending inspection or rework is open. Open its approved inspection plan, record the readings, and review the disposition. Approval updates the exact batch. An active reservation must be released before a batch can be finally rejected.
3. On a job with a recorded failed in-process sample, open the sample and start a linked retest with an explanation. Record every original characteristic. Confirm the original readings remain visible. A waived retest leaves the failure on hold. Review any separate open laboratory evidence.
4. Reopen packing and dispatch for the same order. Verify a newly held reservation disappears from the material picker and the previously prepared bundle is refused. Verify a sibling batch stays available. Check the shipment's trace score and review a missing source under **Settings > Data Health**.

Apply the three migrations in order after reconciling the previous FABLE migrations with the target ledger. The existing company, role, approved plan, instrument and customer requirements remain in the approval path. Historical identification requires recorded lot evidence, and the approval flow reads company-supplied manufacturing specifications.

- `20261124120000_fs_keyed_quality_inspections.sql` adds company-scoped keys, a read-only billet evidence relation, the inspection command and a compatibility path for existing stock release callers. The command detects stale edits and replays request keys. Stock inspection is tracked separately from press QC so it cannot inflate the recorded job QC kilograms.
- `20261124121000_fs_quality_release_evidence.sql` adds linked retest records, the production evidence reader, and database checks and locks across stock reservations, bundle preparation and manifest activation. `get_dispatch_quality_holds` supplies the same current evidence for dispatch preview. The app checks the exact row count so an incomplete response stops dispatch preview.
- `20261124122000_fs_dispatch_heat_trace.sql` adds the keyed trace reader and three-month aggregate. Every recorded consumed billet on a bundle's production job needs an accepted evidence path for the bundle to count as proven.

Signed-in staging is disabled. The hosted read-only check returned PostgreSQL 17.6, with ledger head `20261123091910 order_lifecycle_orchestration_review_fixes`. `get_shared_dispatch_release`, `get_physical_billet_laboratory`, `save_quality_inspection` and `get_dispatch_heat_trace` are absent from AlExMS. Factory acceptance still requires tenant-specific plans and calibrated instruments, a signed-in role check, and a controlled trial with weighed batches. Independent line-level release and outstanding custody-ledger work remain outside this release.

The batch is uncommitted in the detached development checkout. `main` and the named `codex/v1` ref point to `5fbfae8b44cf65b24566b8570e63384c40cd6798`, 25 commits ahead of the detached base. The project-root checkout remains on its separate lifecycle branch at `f4dfbf3a83c810fb1bad94dd0de308382441da72`. Publication requires reconciliation with the named branches and the target migration ledger.

## Files

- Added the three migrations above, `app/(dashboard)/production/[id]/quality/page.tsx`, `components/modules/quality/quality-evidence.tsx`, `components/modules/quality/sample-retest-form.tsx`, `components/modules/dispatches/dispatch-heat-trace.tsx` and `lib/actions/quality-evidence.ts`.
- Updated the existing QC entry, detail, edit and sample pages, the production job, stock-balance and reservation pages, dispatch detail and Data Health. The existing record form, module configuration, record detail, sampling, prepared-bundle and dispatch-form components now expose the relevant decisions and links.
- Updated `lib/actions/operational-records.ts`, `lib/actions/dispatches.ts`, `lib/auth/route-permissions.ts`, `lib/entities/registry.ts`, `lib/validations/schemas.ts` and `lib/workflow/erp-control-panels.ts`. Dispatch requests the exact row count for quality holds and refuses a truncated response before it offers stock.
- Added `tests/fs-batch8-quality-release-sql.test.mjs` and `scripts/verify-fs-batch8-postgres.mjs`. Updated replay, dispatch availability fixtures, finishing receipt browser fixtures and the AP-016 and Batch 7 SQL gates to use the guarded inspection command.
- Updated the inspection-plan, shared lookup and subscription assertions to cover the scoped entry points. Corrected the IST date fixture for the existing procedure, die service and supplier promise checks.

## Quality gates

| Check | Result |
| --- | --- |
| Focused baseline | 47 checks passed before the change. |
| Behavioral SQL and scoped access | 26 focused checks passed. These include exact batch release, unchanged metal quantities, original plan and staff identity, failed and waived retests, laboratory holds, company isolation and the trace denominator. One proven bundle out of three scored 33.3 percent. An empty manifest stayed unscored. |
| Dispatch, finishing and invoice regressions | 91 focused checks passed. Dispatch with incomplete quality hold results stops before offering stock. |
| Chromium workflow checks | All 13 finishing and stock inspection cases passed, including both 375 px and 1280 px layouts. Test identities and local redirects supply the session. |
| First full `npm test` | 3,547 of 3,554 checks passed across 398 files. Seven test assertions failed before the fixture corrections. Raw output is in `.next-fs8-final/full-current.log`. |
| Test fixture correction reruns | All 63 focused checks passed across the route, inspection-plan, lookup, subscription and November SQL tests. The separate reservation-ledger diagnostic passed all 18. |
| Final full `npm test` | 3,546 of 3,554 checks passed across 398 files, with zero skips or cancellations. All seven corrected checks passed. Eight earlier receipt tests failed during the date rollover and had passed in the first run. Raw output is in `.next-fs8-final/full-accepted.log`. |
| Receipt rerun with matching dates | All 37 checks in the Autopilot Batch 3 SQL and Chromium files passed after the database session date matched IST. Raw output is in `.next-fs8-final/receipt-recheck.log`. |
| `npm run test:replay` | PGlite applied all 350 files, including two baselines and 348 migrations. |
| `npm run test:postgres` | PostgreSQL 17.12 applied the same chain. The inherited role matrix covered 2,448 denied direct writes, 170 read RPC role checks and 306 Storage database assertions. Independent sessions verified stock hold and reservation serialization, request replay and no duplicate movement. The disposable cluster shut down. |
| `npm run lint` | Passed with zero errors and five existing warnings. |
| `npm run typecheck -- --incremental false` | Passed. |
| `npm run build` | Default Turbopack build passed with loopback Supabase settings and generated 266 of 266 static pages. Raw output is in `.next-fs8-qa/accepted-build.log`. |
| `npm run test:e2e:staging` | Unavailable. The runner refused disabled staging. Signed-in JWT and Storage API acceptance remains open. |

The first wider verification exposed a factory-manager permission mismatch and outdated decision fixtures. Factory managers retain their existing authority when inspecting a stock batch. Production inspection writes keep their existing role gate. The focused access and SQL reruns passed after the correction. A build tried from the test snapshot was blocked by Turbopack's restriction on an external dependency junction. The production build passed in the designated checkout.

The first full run exposed three outdated assertions about the inspection-plan lookup, saved search selection and subscription scope. Four November checks used a session date that differed from the IST business date after midnight. The corrected checks passed in their focused reruns. The test changes exercise the existing role restriction and date behavior.

The isolated copy's 3,220 files matched the checkout at capture. The updated subscription test was copied and verified before that test file ran. The final comparison found 2,113 matching application, migration, test and configuration inputs with zero differences.

Six Autopilot receipt SQL checks and two Chromium receipt checks failed in the second full run. At 00:15 IST, PGlite's `Etc/GMT-5` session reported 24 November while `Asia/Kolkata` reported 25 November. The [existing receipt guard](../../supabase/migrations/20261029130000_financial_workflow_review.sql#L488) compares the supplied date with session `current_date`, so the fixture's valid IST date was rejected as future-dated. The date-boundary defect remains open for the receipt workflow.

## Next connected batch

| FS | Next acceptance step |
| --- | --- |
| FS-109 | Move remaining read-only aggregate billet consumers and reconcile verified historical lots before retiring the compatibility name. |
| FS-08 | Post finished-stock creation, cutting, custody, dispatch and reversal as exact ledger movements. |
| FS-18 | Join finishing receipts and rejects to that custody ledger after the stock reconciliation is established. |
| FS-110 | Migrate the remaining result writers and formalize current release evidence by physical lot through finishing and packing. |
| FS-117 | Extend validation to the remaining producer types needed by reporting and reconciliation. |
| FS-139 | Schedule reconciled nightly health checks after the new ledger and reference coverage are available. |
| FS-89 | Finish the audited command conversions for the legacy operations tables touched by the stock and foundry flows. |
| FS-43 | Test the affected authorization, history and Storage operations with staging roles. |
| FS-108 | Add independent transfer and finishing receipt races and replace overlapping source-only assertions. |
| FS-118 | Use the staff identity model for custody, finishing sign-off and the remaining keyed production evidence. |
