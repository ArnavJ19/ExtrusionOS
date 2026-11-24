# FS batch 2 implementation and verification

Date: 15 November 2026. Initial and current development HEAD: `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` on `codex/v1` in `.worktrees/codex-v1`. Root reference at investigation: `2833cc0390774638cbde40d8137710f9b4f223ec` on `feat/autopilot-batch-9`.

Ten distinct recommendations were selected. Two meet the local implementation criteria (FS-42 and FS-114); eight remain PARTIAL. The target of ten fully implemented recommendations is not met. No selected item is counted as newly verified-existing or blocked. Larger parent scopes are not promoted because a stage works.

Both checkouts were already extensively dirty. No commit, branch/worktree creation, push, merge/fast-forward, deployment, live Auth change or hosted migration was performed. The newer root PDF/report and Autopilot work was preserved. Reconciliation with that newer history is required before any release; this older development checkout is not a deployable substitute for it.

The root independently advanced to `71a17b1bce853707f62106ae71128080b9f5eb8f` during verification. This batch did not mutate that checkout or integrate its newer commits.

The complete root `FABLE_SUGEGSTIONS.md`, all 139 existing tracker IDs, project instructions and relevant architecture, database, remediation, NOV and Autopilot material were read. Existing batch 1 evidence is retained. The baseline rechecked 28 foundation/reference/action tests. Selection and acceptance are in `FS_BATCH_2_PLAN.md`; exact per-item evidence/files/tests are in `FS_BATCH_2_RESULTS.json` and merged into `FS_PROGRESS.json`.

## Selected implementation

| ID | Gap and actual change | Database and verification | Status |
| --- | --- | --- | --- |
| FS-06 | Audited invitation revoke/resend, provider-failure feedback, immutable quarterly roster signatures, paginated owner review and canonical access navigation. | Serialized staff/invitation changes; stale review/hash refusal, token rotation, reason/role/company checks; action, SQL and phone/desktop tests. Global logout/MFA and hosted acceptance remain. | PARTIAL |
| FS-08 | Capture existing central inventory movements into immutable stock evidence and show paginated drift reconciliation. | Source transaction and ledger capture are atomic; observed opening is explicitly unsigned. Arithmetic and drift rollback pass. Other material writers and signed physical openings remain. | PARTIAL |
| FS-42 | RESTRICT business history; forbid hard deletion; immutable receipt economic facts and separate reversal facts; retain canceled cutover orders/invoices and original import evidence. | Seven parent FK targets, database guards and actual-role privilege refusals. Canonical payment reversal and cutover reversal/reload regressions pass. | IMPLEMENTED locally |
| FS-43 | Declarative executable role/table/RPC matrix and native concurrent operations, integrated into the existing CI replay runner. | 15 roles plus inactive/foreign identities; 1,054 denied DML cells, 68 RPC and 68 seeded row checks. Full database/Storage/JWT coverage remains. | PARTIAL |
| FS-89 | Server-only audited/idempotent die creation, compare-and-set module flags, closed direct privileged writes and canonical staff access; lint blocks new browser table writes. | Spoofed identity, invalid source/classification, stale flags and two-backend duplicate submissions tested. Exactly 32 existing calls in 16 clients remain inventoried. | PARTIAL |
| FS-109 | Reconcile exact real counted lots to legacy billet identities, freeze mapped balances and propagate linked incoming/lab holds to physical allocation. | Company FKs, immutable evidence, supplier/certificate/geometry/kg checks and shared lab/allocation lock. Mapping UI tested at 375/1280px; native concurrent hold blocks allocation. Legacy retirement remains. | PARTIAL |
| FS-113 | Company/order/profile/line FK plus trusted job-line projection, split planning and detail evidence. | Existing commitment arithmetic retained; 60+40 kg accepted and 60+41 refused. Historical scheduling remains usable; many-line output attribution and unresolved old links remain. | PARTIAL |
| FS-114 | Generated packed-row and dispatch keys on goods invoice lines, exact composite FKs, invoice detail evidence and paginated link-health RPC. | Existing database quantity/rate/coverage/packing locks reused; 25 kg x INR 300 = INR 7,500, overbilling and packed-history deletion refused; charge lines remain valid. | IMPLEMENTED locally |
| FS-115 | Current dispatch/receipt session evidence, independent manual-reading approval bound to its exact hash, immutable finalization and dispatch UI. | Existing real source keys reused. Stale, self/unauthorized approval and invalid finalization refused; existing weighing regressions updated to use approval. Purchase entry links, scrap and agreed weight-basis/fallback integration remain. | PARTIAL |
| FS-133 | Shared half-up helper/formatter, 180 UI expression migrations, expense/blend calculation extraction and lint boundaries. | Positive/negative PostgreSQL tie parity and independently checked expense arithmetic; remaining GST/recovery/KPI formulas and monetary formatter consolidation keep the parent incomplete. | PARTIAL |

## Workflows and migration safety

Eight additive migrations were created, in this order:

1. `20261117090000_fs_history_integrity.sql`: replace cascades, preserve business parents, immutable ledgers, payment reversals and cutover reversal archive/compatibility.
2. `20261117091000_fs_invoice_packed_keys.sql`: stored generated packed provenance, composite FKs and historical link-health RPC.
3. `20261117092000_fs_privileged_commands.sql`: secure die creation, idempotency, audited flag CAS and revoked direct privilege edits.
4. `20261117093000_fs_production_line_keys.sql`: exact source-line key, trusted projection/backfill and source audit.
5. `20261117094000_fs_access_review_and_invitations.sql`: invitation lifecycle, serialized roster snapshots/signatures and owner-scoped role-seeding wrapper.
6. `20261117095000_fs_stock_ledger_capture.sql`: central inventory accounts/movements, compatible-unit capture, drift guard and reconciliation.
7. `20261117100000_fs_billet_identity_reconciliation.sql`: immutable exact lot mapping, legacy freeze and serialized linked quality gate.
8. `20261117101000_fs_document_weighing_evidence.sql`: independent manual approval, immutable finalized readings and current document evidence.

The migrations add no manufacturing limits, recipes or prices and delete no historical production records. Structural backfills use exact recorded keys only. Invoice/job FKs are added NOT VALID and validate only when their complete historical source scan is clean. Unresolved history remains visible; it is not silently repaired or assigned a source. Stored generated invoice keys avoid firing historical invoice-edit triggers. Some migrations change existing function bodies and privileges; they require the verified predecessor chain and an explicit release reconciliation, not isolated copying into the hosted ledger.

Cutover compatibility preserves the existing authorization/reference checks and transaction. Reversing an opening order cancels it and retains its lines. Reversing an unused receivable cancels it. The original section and import rows are archived before staging rows are cleared for a corrected upload. Reposting excludes canceled orders. Payment reversal retains the original receipt amount and appends one reversal fact on an idempotent retry.

The new stock tables capture existing central movements; they are not yet the authority for every physical stock model. Observed historical openings are labeled `observed_projection`, never signed physical stock. A balance mismatch aborts the source post. Billet identity reconciliation attaches an existing physical lot only after exact source evidence matches, and never converts aggregate kg into an invented count. Laboratory changes and physical allocations acquire a common lock so a new failure cannot race through allocation.

Weighing vehicle-load net includes packaging. It must not replace separately measured packed-metal kg or individual partial receipts without an approved basis. A responsible manager independent of the opener/readers must approve current manual evidence; changing readings, calibration, vehicle or quantities invalidates that approval. Scrap integration is deferred because the newer root implementation is not reconciled into this older checkout.

Primary new UI/code: owner review at `/settings/access/review`, central ledger at `/inventory/reconciliation/ledger`, physical lot mapping at `/inventory/billet-reconciliation`, document evidence at `/inventory/weighing/[kind]/[id]`, and panels on existing production, dispatch and invoice detail pages. The existing access/die/enterprise forms use the new commands. New actions are in `lib/actions/fs-access-lifecycle.ts`, `fs-module-access.ts`, `fs-source-integrity.ts` and the existing `die-actions.ts`. UI entry files and all selected-item edits are listed in the JSON results. The rounding migration changes only matched expression spans/imports to preserve surrounding user work.

## Quality and acceptance

| Gate | Result and evidence |
| --- | --- |
| Baseline foundation/reference/actions | 28 passed before implementation. |
| First full suite | 3,449/3,456 passed; seven failures were investigated and fixed, not labeled pre-existing. `docs/evidence/FS_BATCH_2/full-tests-first.log`. |
| Compatibility reruns | Payment/weighing/invoice affected groups passed; historical source scheduling 23/23 and final history/access 21/21. Their logs are retained. |
| Final full suite | PASS, 3,458/3,458 tests, zero failures, cancellations or skips. `docs/evidence/FS_BATCH_2/full-tests-final.log`. |
| Lint | PASS, zero errors and five existing warnings. `lint-final.log`. |
| Typecheck | PASS. `typecheck-final.log`. |
| Production build | PASS with synthetic local public Supabase configuration, default Next.js build. `build-final.log`. |
| PGlite migration replay | PASS, two baselines + 312 migrations = 314 files, repeated after the compatibility edits. `replay-final.log`. |
| Native PostgreSQL 17.12 | PASS, all 314 files and schema contracts; 204 existing audit refusals plus 1,054 batch-2 DML refusals; 68 RPC/68 seeded row checks; two-backend chemistry/die idempotency; uncommitted lab failure serializes with and blocks allocation. `postgres17-native-final.log`. Owned cluster stopped. |
| New browser/action acceptance | PASS 12/12: eight real React browser scenarios at 375/1280px plus four server-action tests. Synthetic session adapter, real replayed SQL, mocked email provider. `browser-actions-final.log`. |
| High-severity dependency audit | PASS: no high/critical advisories; seven existing moderate development-tool advisories. `dependency-audit.log`. |
| Dedicated authenticated staging | UNAVAILABLE: runner refuses disabled/unconfigured staging. `staging-gate.log`. No production substitution. |

The initial failures covered destructive cutover reversal, a test that mutated reversal metadata directly, missing new manual approvals, a legacy invoice seed lacking source keys, legacy scheduling blocked by an unchanged bad source, and a stale source assertion for the retired enterprise staff editor. Fixes preserve the integrity rules and use valid commands/source evidence. One intermediate local replay attempt found pre-existing cluster roles after recreating its disposable database; the native runner now tolerates existing role objects while still requiring an empty local `fs_replay` database. Browser sandbox/cache attempts and native setup failures remain in the evidence directory and are not counted as passing runs.

Hosted read-only verification on AlExMS (`pkawmdxtmsdgigsehcmb`, PostgreSQL 17.6) found Autopilot batch 8 as the latest ledger entry (`20261114213606`). Hosted `alloy_specifications`, `stock_movements` and the new invoice packed key are absent. Consequently both FS foundation and this batch remain local. The audit-log INSERT grant was observed, but an effective hosted RLS mutation was not attempted. `hosted-read-only-baseline.json` contains the nonsecret catalog evidence. No dedicated EOS staging project was identified.

Before factory acceptance, a release operator must reconcile newer root/hosted Autopilot versions, replay the exact combined history in dedicated staging, review validation notices and unresolved keys, and verify signed-in roles/Storage and concurrent source operations. Then exercise owner invite lifecycle and roster signatures, real positive/negative die submissions, stock issue/return drift refusal, exact physical billet mapping and lab hold, split production, invoice bundle parity and independent manual weighing with actual instruments. Obtain signed physical openings and authoritative source metadata; no generated fixture is manufacturing evidence. Preserve a backup and a tested restore path. Roll back application exposure through supported deployment/configuration procedures; do not drop new history tables or reverse an applied integrity migration by deleting data.

All 337 original evidence-image hashes were verified, and 136 files regenerated by the suites were restored to their exact initial contents. The new batch-2 screenshots remain. Regenerated older images are retained in the task visualization artifact directory. The manifest and restore result are in `docs/evidence/FS_BATCH_2/preserved-evidence-manifest.json` and `preserved-evidence.log`. Final tracked diff whitespace validation passes.

The full tracker has 139 unique IDs. Final counts are IMPLEMENTED 8, VERIFIED_EXISTING 0, PARTIAL 12, BLOCKED 3, SUPERSEDED 1 and NOT_STARTED 115, with IN_PROGRESS 0; these were derived and validated from the items. FS-119 remains under FS-08. FS-01/14 remain partial parents and are not separate new completions. The next ten conditional engineering candidates are FS-89, FS-06, FS-109, FS-08, FS-43, FS-113, FS-115, FS-116, FS-117 and FS-133, with reasons/prerequisites in the results. Their remaining stages are next-run work. Full closure still depends on the documented external evidence and staging gates; FS-111/110/139 remain deferred behind unfinished prerequisites.
