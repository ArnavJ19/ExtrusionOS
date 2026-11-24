# FS batch 3 implementation report

Date: 17 November 2026. Working checkout: `.worktrees/codex-v1`.

## Batch summary

**Ten IDs selected; zero full recommendations completed; ten remain PARTIAL.** This batch delivers tested integrity and authorization stages. It does not meet the target of ten fully implemented parent recommendations. No item is promoted just because its new stage passes tests. Batch counts: IMPLEMENTED 0, PARTIAL 10, BLOCKED 0, VERIFIED_EXISTING 0.

Development started at `3bd03b48246eba90ac7ea7d8d4720d2b899aceab` on `codex/v1`; HEAD remains unchanged. Root started at `71a17b1bce853707f62106ae71128080b9f5eb8f` and advanced independently through `e4ea57bb71bebf7d4936be2ea70f40df14285f17` to the closing observation `3232808401a26517eea71dca1048d7251f86f074`, on `feat/autopilot-batch-10`. Both dirty checkouts and the latest root PDF/report/Autopilot work are retained. This run creates no branch or worktree, commit, remote push, merge, hosted migration or deployment. The root is an active, dirty feature checkout, so it is not fast-forwarded or repurposed as `main`.

The complete root `FABLE_SUGEGSTIONS.md`, all 139 tracker entries, prior two-batch evidence, project instructions, audit remediation and relevant catalogue/architecture/database documentation informed selection. Later corrected findings govern the scope. FS-119 remains part of FS-08. Prerequisites for FS-111/110/139 remain incomplete; no later optional module substitutes for them.

## Implementation table

Exact per-ID files, test files, acceptance state, blockers and evidence are retained in `FS_BATCH_3_RESULTS.json` and merged into `FS_PROGRESS.json` without replacing earlier histories or the concurrently updated hosted-apply receipt.

| ID | Actual missing behavior | Code/workflow delivered | Database/security changes | Evidence and final status |
| --- | --- | --- | --- | --- |
| FS-06 | Token read and invitation activation could disagree after a resend. | Acceptance passes the exact credential hash and reports replaced credentials; existing Auth-user compensation remains. | A credential-bound service-only transaction locks against resend/review, checks identity/expiry and audits activation once. Token-free API execution is revoked. | Positive, wrong identity, stale/rotated token, role refusal and native concurrent resend/acceptance. PARTIAL: sessions/MFA and real Auth acceptance remain. |
| FS-08 | Central inventory ledger had no physical billet-store capture. | Searchable, sortable, server-paginated billet ledger review, with physical detail links and explicit weight/opening/custody uncertainty. | Existing shared accounts/movements gain billet source events; append-only receipts/issues/returns/corrections preserve source snapshots and actor. Allocation retains metal. | Independent 65.670 + 0.330 - 66 = 0 kg, repeat write, visibility and immutability checks. PARTIAL: all-material authority, WIP, custody and signed openings remain. |
| FS-43 | Storage outcomes were documentary rather than executable matrix cells. | One declarative matrix and a reusable native/PGlite harness. | 306 role/bucket/operation/folder checks with API-equivalent grants exercise RLS; CI's native entry point runs these and new concurrency checks. | 15 roles plus inactive and foreign identities, three private buckets. PARTIAL: every table/RPC/bucket and hosted Auth/Storage bytes remain. |
| FS-89 | Nitriding posted caller identity and loosely coerced values directly from the browser. | Shared validation, server action, actual form, stable retry identity, duplicate guard, disabled in-flight fields, clear failure feedback. | Audited JWT-derived command, same-company die, numeric/status checks, idempotency, direct DML revocation and composite source key. | Actual forms at 375/1280 px, malformed/unauthorized input, zero/null preservation and two native submissions yielding one record/audit. PARTIAL: 31 legacy calls in 15 files remain. |
| FS-109 | Lab/incoming records lacked real physical keys behind reviewed legacy mappings. | Existing mapping action now propagates concrete canonical lot identity. | RESTRICT composite lot keys, exact backfill, immutable source identity, private implementation and consistent consumer/quality/source lock order. | Wrong identity refused, held lots remain held, no invented stock, native mapping/lab-note overlap commits without deadlock. PARTIAL: legacy producers/readers and authoritative reconciliation remain. |
| FS-113 | Source reassignment could rewrite started-job genealogy; unresolved jobs had no review list. | Management source-line review with real job/order links and loading/error/empty/paging/sort states. | Physical issue/output/inspection history prevents source reassignment; ordinary remarks/scheduling with unchanged identity remain usable. | Started-job negative mutation and unchanged-remarks checks, role/input checks. PARTIAL: multi-line job/output/stock/packing attribution remains. |
| FS-115 | Purchase receipt completion did not expose its weighing route. | A successful receipt save links its returned ID to the existing evidence and manual-approval workflow. | No new weight total or competing ledger. Existing vehicle-load/metal separation remains. | Existing weighing/manual-approval SQL/browser regressions and build; new link is wired, not signed-in purchase acceptance. PARTIAL: scrap, complete receipt navigation, approved basis and instruments remain. |
| FS-116 | No audited in-app operation validated already-reconciled structural constraints. | Owner/admin evidence form and explicit pending-mapping feedback on data health. | Only allowlisted clean constraints validate; unresolved keys remain pending; reason/actor/result are audited. No historical row is deleted or nulled. | Real-role refusal, malformed input, actual clean constraint validation and phone/desktop forms. PARTIAL: canonical maintenance parent and historical orphan resolution remain. |
| FS-117 | Core type/id links and URL spelling were unmanaged. | Shared registry/helper, notification integration and a paginated owner/admin link-health screen. | Sealed 17-type registry; registered aliases normalize; deferred existence/company/non-deleted-source checks retain BEFORE-source notifications. | SQL/TS registry equality, safe URLs, foreign/missing source and malformed type cases, commit-time native refusal. PARTIAL: other consumers and unregistered domains remain. |
| FS-133 | Energy forms repeated arithmetic and showed zero cost/kg for missing production. | Entry, edits, previews, summaries and loaded values use one calculation path and common currency display. | No schema change; monetary half-up and four-decimal per-kg contracts stay explicit. | 125 x 7.84 = 980; 980 / 400 = 2.45; monetary tie, zero, missing basis, negative/non-finite and overflow cases. PARTIAL: remaining formula/formatter inventory remains. |

## Workflows and architecture

Nitriding uses `recordDieNitridingAction` and `record_die_nitriding_atomic`. The server and database derive identity independently; client-supplied company/actor fields are discarded. A retry key binds to the sanitized payload and die. Blank observations remain unknown; zero is an observation. Measurement limits and furnace recipes are not invented.

`accept_invitation_credential_atomic` is callable only by the service role. It compares the token actually presented with the locked invitation, checks the intended email and expiry, delegates to the existing atomic staff activation and records one audit. The older token-free implementation remains an internal helper whose service-role/API execution is revoked. This requires the matching application route when eventually released; do not deploy the database change under an older frontend/API that still calls the revoked helper.

`stock_movements` remains the shared ledger. `billet_stock_events` is immutable source evidence for it, not a second editable on-hand balance. Billet stores on hand count cast/allocated kg; issue leaves stores, while issued WIP and the plant mass balance remain separate unfinished stages. Existing `measured_weight_kg` wins over recorded weight, and absent measurement is labelled unverified. Opening snapshots are unsigned projections, not physical receipts. Billet ownership is explicitly unverified rather than asserting customer metal belongs to Omalco.

The canonical billet consumer keys derive only from `billet_lot_identity_links`. A public wrapper locks existing lab/incoming consumer rows, then the shared lot-quality key, then calls the original audited reconciliation implementation privately. This avoids reversing the row/key order of laboratory edits. Concurrent new requests wait and see the committed identity. Keys never fabricate physical billets or override a quality hold.

`entity_types` lists 17 supported source domains. The TypeScript helper builds a local path, not an authorization decision; notification actions still check role and current permitted source records. Registered task/notification references are checked at transaction end so notifications emitted by a parent's BEFORE trigger remain valid. Unregistered legacy domains and stale historical references are reported without silent rewriting; other polymorphic tables remain outside this stage.

New review routes are `/inventory/reconciliation/billets`, `/production/source-lines` and `/settings/data-health/entities`. Each defaults to ten rows, pages and searches on the server, sorts, clamps out-of-range pages, and has loading, empty and unavailable states. Existing pages link to them. Reference validation is on `/settings/data-health`; a saved purchase receipt links to `/inventory/weighing/purchase_receipt/[id]`.

## Migrations and access rules

All five migration files are local, additive stages with bounded lock waits; no live migration was applied by this run:

1. `20261117110000_fs_credential_acceptance_and_nitriding.sql`: credential-bound acceptance, activation audit and nitriding command/permissions.
2. `20261117111000_fs_physical_billet_ledger.sql`: extend existing accounts/movements, immutable physical source events and reconciliation RPC.
3. `20261117112000_fs_canonical_lot_and_job_sources.sql`: canonical consumer keys/backfill, reconciliation lock wrapper, started-job source guard and review RPC.
4. `20261117113000_fs_reference_validation.sql`: audited allowlisted structural validation.
5. `20261117114000_fs_entity_reference_registry.sql`: sealed entity metadata, normalization, deferred source checks and health RPC.

New business tables retain company keys, RLS and RESTRICT history references. Direct writes to new stock evidence and nitriding history are denied to application roles. Stock evidence is readable only by the existing stores/management/accounts roles; source-health and reference-validation operations have narrower management/owner gates. Private helper execution is revoked from anonymous/authenticated callers. No service credential is imported by a client component.

The release must coordinate the application and migration prerequisites with the active root/hosted chain. The read-only overlay in `fs-batch3-migration-overlay.mjs` verifies the recorded hosted Batch 9 + FS foundation/batch-2 history plus these five files without editing either checkout's migrations. This is compatibility evidence, not a root merge or hosted apply.

## Quality report

The final machine-readable close-out is `docs/evidence/FS_BATCH_3/final-quality.json`. Raw attempts, failures, corrected reruns, screenshots, test counts and command exit codes are retained beside it. The complete final suite passes **3,476/3,476**, with no failures, skips or cancellations. Default Turbopack and dedicated staging limitations remain explicit.

| Command/check | Observed result and limits |
| --- | --- |
| Baseline foundation/reference/server-action tests | PASS: 23 tests before implementation. |
| Existing FS regression group | PASS: 42 checks before final hardening. |
| `npm run lint` | PASS: zero errors, six existing warnings. Final repeat is recorded in the quality JSON. |
| `npm run typecheck` | PASS. The webpack build also runs TypeScript; final repeat is recorded. |
| `npm test` | Final complete suite PASS: 3,476/3,476, no failures/skips/cancellations (`full-suite-final.log`). First completed suite: 3,465/3,475 with ten environmental browser timeouts. Nine Chrome-launch cases and the complete 12-test operator group passed isolated reruns with installed test Chromium before the successful complete repeat. |
| Batch-specific SQL/unit/browser/RLS | PASS: 17 checks in the earlier combined group; the started-job protection scenario expands current coverage to 18. The final full suite and combined-history replay include that scenario; the compatibility release also verifies the final private-helper boundary. |
| `npm run test:replay` | PASS: 319/319 files (two baselines and 317 migrations), zero failures; final wrapper compatibility also replays through the combined-history tests. |
| `npm run test:postgres` | PASS on PostgreSQL 17.12: two baselines, 317 migrations and schema/security contracts; all three FS verification groups. Existing 204 audit refusals, 1,054 mutation refusals, 68 RPC and 68 row-visibility checks remain passing. Batch 3 adds 306 Storage checks and real independent-session races for retries, invitation rotation and mapping/laboratory edits. |
| Combined hosted-history overlay | PASS: 322 recorded baseline migrations plus five batch-3 migrations, two baselines; nine executable SQL/Storage checks. Source file hashes/content are checked; no checkout migration is rewritten. |
| `npm run build` | FAIL: Turbopack CSS worker exits before connection, both sandboxed and unrestricted attempts. This is retained as a failing default gate. |
| `npm run build -- --webpack` | PASS: production build including TypeScript, route/static generation and traces; final run is recorded. Synthetic local Supabase URL/publishable values are used for build only. No hosted deployment is inferred. |
| `npm audit --audit-level=high --json` | PASS at the requested threshold: zero high/critical findings; seven moderate findings remain. No dependency update is introduced by this batch. |
| `npm run test:e2e:staging` | UNAVAILABLE/REFUSED: dedicated staging is disabled and the required explicit isolated-staging mutation configuration is missing. No skip override is used and no production substitute is attempted. |

The real nitriding and reference-validation forms are exercised at 375 and 1280 px with current Zod, server actions and replayed SQL behind synthetic identity boundaries. They cover invalid input, unauthorized roles, durable saves and no horizontal overflow. These tests are not signed-in Supabase Auth sessions. The new server-rendered review pages and purchase link have build/source validation; they do not have hosted UAT evidence.

## Hosted state and deployment

The user explicitly approved a read-only AlExMS metadata query after automatic review initially rejected missing hosted authorization. The successful check reads no business rows and performs no mutation. It reports the latest ledger entry as `20261117140332`, `autopilot_batch_9`; the earlier `stock_movements` ledger exists. Batch-3 billet events, entity registry, credential-acceptance RPC and nitriding RPC are absent. Exact metadata is in `hosted-read-only-metadata.json`.

The existing prior hosted-apply receipt is retained in the tracker. That receipt does not deploy this batch. Full hosted function/RLS parity, deployed frontend identity, signed-in sessions, physical scales and operator acceptance are not established by this metadata query.

## Files and preserved work

Per-ID implementation files are listed in the results JSON. Shared test/infrastructure additions include `scripts/fs-batch3-evidence.mjs`, `scripts/fs-batch3-migration-overlay.mjs`, `scripts/verify-fs-batch3-postgres.mjs`, `scripts/lib/fs-storage-matrix.mjs`, `tests/fixtures/fs-storage-matrix.json`, the four new batch-3 SQL/unit/browser/Storage test files and the progress reconciliation/close-out scripts. Existing `scripts/replay-postgres-migrations.mjs`, the browser fixture, legacy mutation baseline and invitation contract test are extended incrementally. The new forms and pages reuse existing controls and visual patterns.

No existing screenshot is accepted as disposable. The initial manifest captures 345 pre-existing evidence-image hashes; original images are kept in the task artifact directory, regenerated older screenshots are retained separately and final restoration/hash verification is recorded in the quality JSON. The four new batch-3 screenshots remain in this batch's evidence directory. The owned PostgreSQL cluster is stopped at close-out; synthetic databases and logs are retained rather than deleted.

## Acceptance still required

1. Provision and authorize isolated staging, apply the reconciled migration chain there and deploy the matching application. Confirm old invitation credentials cannot activate after resend, compensating temporary Auth-user cleanup works, deactivated accounts lose access, and session/MFA operations follow a supported provider contract.
2. Obtain physical signed openings, measured billet/lot/certificate/custody evidence and approved weight/invoice rules. Reconcile every material writer and WIP before relying on the parent stock ledger or plant metal balance.
3. Exercise partial issues, returns, reversals, held lots, missing measurements, simultaneous mapping/lab decisions, source reassignment refusal, packing/invoicing lineage and independent manual weighing with actual roles and instruments.
4. Complete legacy billet retirement, multi-line production and all output attribution; resolve the authoritative maintenance parent and historical orphans; finish every polymorphic consumer and remaining browser/Storage writes.
5. Review the moderate dependency findings and the default Turbopack worker failure. The webpack build passes, but the default command is not silently relabelled as a pass.

## Next batch and progress

The next ten conditional engineering candidates remain FS-89, FS-06, FS-109, FS-08, FS-43, FS-113, FS-115, FS-116, FS-117 and FS-133, in that priority order. Their reasons and prerequisites are in the results JSON. They are completion work on the existing partial scopes, not ten new cosmetic features. No next-batch implementation is started here. FS-111/110/139 remain behind their actual prerequisites; FS-02/05/45 retain their external blockers.

Across all 139 IDs: IMPLEMENTED 8, VERIFIED_EXISTING 0, PARTIAL 13, BLOCKED 3, SUPERSEDED 1, NOT_STARTED 114, IN_PROGRESS 0. The single status-count change is FS-117 from NOT_STARTED to PARTIAL. Prior implementations retain their own acceptance limits and are not recounted as new work.
