# 08 — Test and regression register

Branch `feat/final-consolidation`, 13 Dec 2026, Windows 11, Node 22.20.0. Logs were kept in the session scratchpad, not committed.

## Gate results

| Gate | Command | Result |
| --- | --- | --- |
| Install | `npm ci` | pass |
| Lint | `npm run lint` | pass (0 errors) |
| Typecheck | `npm run typecheck` | pass |
| Unit | `npm run test:unit` | pass: 1,429 / 1,429 (+7 migration-tooling tests) |
| Runtime dependency audit | `npm audit --omit=dev --audit-level=high` | pass: 0 vulnerabilities |
| Production build | `npm run build` (Turbopack) | pass |
| First-load budget | `node scripts/check-first-load-budget.mjs` | pass, all 6 routes (see `09`) |
| Database (PGlite) | `npm run test:database` | pass: 2,204 / 2,204 (13 Dec, after Phase 2) |
| Native PostgreSQL 17 | `npm run test:postgres` (Docker `postgres:17`) | **pass: all 10 batches** (run 8, 13 Dec) |
| Browser | `npm run test:browser` | not run in this pass |
| From-empty replay | `npm run test:replay` | 519 migrations + 2 baselines replayed cleanly on native PG17, schema/security contracts (incl. Phase 2) pass |
| Migration history | `npm run db:checksums` | pass: 519 recorded, no CRLF files |
| Authority register | `npm run db:authority -- --check` | current |
| DB contracts / types | `npm run db:replay`, `npm run db:contracts` | not run: needs the local Supabase stack |

## Native PostgreSQL 17 runs

| Run | Outcome | Cause | Action |
| --- | --- | --- | --- |
| 1 | Container rejected | Node's `spawnSync('docker')` returns `ENOENT` on this Windows machine | Run with `FS_REPLAY_DOCKER_BIN` set to the full `docker.exe` path |
| 2 | Batch 1 failed at `/latest chemistry/` | The AUD-001 audit assertion **passed** (two overlapping backends → 1 row, 1 audit). The release guard still refused release, but its wording changed in `20261201200700` | Regex accepts the superseding wording; the status-unchanged assertions that follow are kept |
| 3 | Batches 1–3 passed; batch 4 failed | `post_inventory_adjustment` now needs independent approval above the company threshold (`20261206120000`, default 0). The fixture predates this rule. | Fixture sets a synthetic threshold of 5 for its own company; the maker-checker rule is unchanged |
| 4–6 | Infrastructure timeout | `docker exec` exceeded its 180 s limit while the PGlite suite ran | `FS_REPLAY_SQL_TIMEOUT_MS` (default unchanged for CI) |
| 5 | Batch 7 failed on wording | `20261202100800` reworded the over-allocation guard; the competing session still waited and was refused | Regex accepts both wordings (batches 7 and 10) |
| 6 | Batch 9 counted 6 movements, expected 4 | `20261202101000` added a separate vendor-custody account with its own issue/receipt legs | Assertion split: 4 finishing legs, and 2 vendor legs that must net to 0 |
| 7 | Batch 10: shared job got an unexpected finishing job | **Defect:** CRLF checkout made a text patch in `20261125140000` a no-op | `.gitattributes` LF for SQL; `db:checksums` refuses CRLF |
| 7b | Batch 10: packing refused | **Defect:** `20261202100800` blocked dispatch of finished shared lots whenever finishing rejected metal | `20261213400000` |
| 8 | **All 10 batches pass** | — | — |

Measured in run 3:
- Batch 1: 15 roles, 17 identities, 204 direct audit-table refusals, overlapping backends `[1694,1696]`, 1 duplicate-submission row, 1 audit
- Batch 2: 3,672 direct-mutation refusals, 459 RPC input/role checks
- Batch 3: storage RLS (306 checks), nitriding concurrency, invitation rotation

## Regression tests added or changed

| Test | Change | Proves |
| --- | --- | --- |
| `tests/fs-foundry-workstream.test.mjs` | Audit-row assertions for recording and approval | Fails with the AUD-001 migration removed and passes with it (checked both ways) |
| `tests/fs-batch2-sql.test.mjs` | A balance change without a movement is refused at commit; legacy drift still contained | Fails without `20261213200000` (2 failures) and passes with it |
| `tests/migration-tooling.test.mjs` | Statement splitter, checksums, CRLF refusal, trigger order, body fingerprint | 7 / 7 |
| `sql/fs-schema-contracts.sql` | Phase 2 contracts: dispatcher reachability, inventory ledger trigger, audit view security | Passes on native PG17; fails when a dispatcher is renamed out of the chain |
| `scripts/verify-fs-batch{7,9,10}-postgres.mjs` | Superseding wording / vendor legs | Every control still asserted |
| `tests/autopilot-batch2-sql.test.mjs` | AP-028 edit date derived from the proposal; asserts `edited_fields = ['scheduled_for']` | No dependency on the day of the week |
| `scripts/verify-fs-postgres.mjs` | Superseding guard wording | Release still refused for a failed latest sample |
| `scripts/verify-fs-batch4-postgres.mjs` | Synthetic stock-adjustment threshold | The unit race is tested without bypassing maker-checker |

## Phase 3 (13 Dec 2026)

| Test | Covers | Result |
| --- | --- | --- |
| `tests/phase3-event-backbone-sql.test.mjs` | Correlation per business transaction, causation from a subscriber, version 1; a failed emit re-emitted once by the scheduled scan with its original dedupe key, no duplicates, safe closure of unqualified or unsupported sources | 3/3 |
| `tests/phase3-preparation-deadlines-sql.test.mjs` | Unset lead times reported not invented; cast route 11 h + 2 h buffer = late, die preheat 2 h + 2 h = due within 24 h; exact deadline arithmetic; no duplicate alerts on repeat runs; reschedule resolves alerts; stock allocation route; prepared die; held job; role, validation, anon and company isolation | 3/3 |
| `tests/phase3-department-handoffs-sql.test.mjs` | New RFQ, value addition and loading-completed alerts raise once and resolve on the real next state; an alert failure is recorded and never blocks the finishing job | 3/3 |
| `tests/phase3-preparation-unit.test.mjs` | Lead-time input limits and response coercion | 2/2 |
| `tests/fs-events-communication-sql.test.mjs` (existing) | Regression after `fs_emit` / `fs_events_dispatch` / `fs_events_scan` changes | 24/24 |
| `sql/fs-schema-contracts.sql` | Phase 3 contracts (event columns, reconciliation in the scan, deadlines in the hourly run, 4 handoff triggers, lead-time RLS and anon refusal) | pass |

Full gates: lint pass; typecheck pass; build pass (`/production/preparation` built); unit 1,431/1,431; PGlite `test:database` 2,213/2,213 (a first run made while lint, typecheck and build ran concurrently showed load-related failures in Autopilot batch 6/7 suites; batch 7 alone passed 13/13 and the isolated full rerun passed everything); `db:checksums` 522 match; `db:authority --check` current; native PostgreSQL 17 `test:postgres`: 2 baselines + 522 migrations replayed, contracts pass, all 10 batches pass.

## Phase 4 (13 Dec 2026)

| Test | Covers | Result |
| --- | --- | --- |
| `tests/phase4-sop-engine-sql.test.mjs` | Plan validation of new kinds and modifiers; qualification gate (none, expired, independent) using the shared competency standing rule; die QR/typed scan matched to records; calibrated instrument offered only when its latest check passed and is current, reading inside its range; typed-name signature; photo and document must exist in this run's storage folder; waiting period refusal; conditional step skipped or applied; parallel group in any order; coverage register of 36 areas with role checks and audit; database output parsed by the UI schemas | 6/6 |
| `tests/phase4-sop-unit.test.mjs` | Plan rules in the editor, bounded evidence fields and run-shaped storage paths, run view defaults, scan parsing (label id, typed code, links refused) | 4/4 |
| `tests/guided-sop.test.mjs`, `tests/sop-server-actions.test.mjs` (existing) | Regression of the guided SOP engine, including transaction prerequisites rechecked at completion | 13/13 |
| `sql/fs-schema-contracts.sql` | Phase 4 contracts (36 areas, qualification, evidence and allowed steps in the command, shared competency rule, anon refused, evidence check private) | pass |

Full gates: lint pass; typecheck pass; build pass (`/tasks/procedures/coverage` built); unit 1,435/1,435 (1,431 earlier plus 4 new); PGlite `test:database` 2,218/2,219 — the one failure, `AP-066` in `tests/autopilot-batch2-sql.test.mjs`, depends on the wall clock (its shift window is taken when the test starts and the run crossed the 22:00 shift change); it passes when run alone. A second full run was invalidated by the harness's own guard because a new migration file was added during it ("Migration source changed after preparing the test database"), not by a defect. `db:checksums` 523 match; `db:authority --check` current; native PostgreSQL 17 `test:postgres`: 2 baselines + 523 migrations replayed, contracts pass, all 10 batches pass.

## Phase 5 (13 Dec 2026)

| Test | Covers | Result |
| --- | --- | --- |
| `tests/phase5-aps-sql.test.mjs` | Frozen horizon unset by default and set only by owner/admin; inside the fence a planner's move, cancel, draft, delete or new scheduled slot is refused; a manager's direct change is allowed and recorded; requests decided by a different manager with a note, stale requests never apply; capacity forecast utilisation and bottleneck, unmeasured resources stated; die-failure, billet-shortage and delivery-date scenarios | 5/5 |
| `tests/phase5-aps-unit.test.mjs` | Command bounds (horizon, move window, decision note, forecast weeks), forecast parsing, load bands without invented thresholds | 2/2 |
| `sql/fs-schema-contracts.sql` | Phase 5 contracts (frozen guard enabled, RLS on policy and requests, anon refused, no direct inserts, new scenario kinds) | pass |

Full gates: lint pass; typecheck pass; build pass (`/production/aps` built); unit 1,437/1,437; `db:checksums` 524 match; `db:authority --check` current; native PostgreSQL 17 `test:postgres`: 2 baselines + 524 migrations replayed, contracts pass, all 10 batches pass. PGlite `test:database` 2,213/2,224. The run crossed IST midnight, and 11 tests in five files (`fs-events-communication`, `fs-phase4`, `nov-batch3`, `order-lifecycle-orchestration`, `order-lifecycle-orchestration-phase8`) failed on the gap between the IST business date and the UTC date, for example "A payment receipt dated 2026-12-13 cannot predate its invoice dated 2026-12-14". The same 11 fail identically with the Phase 5 migration removed (rerun at 18:46 UTC, 80 pass / 11 fail both ways), so they are pre-existing and depend on the clock: they fail only between 00:00 and 05:30 IST. Recorded as a test-harness defect: these tests mix UTC and IST "today".

## Phase 19 — §54 scenario validation matrix (15 Dec 2026)

**What was added.**
- `tests/phase19-properties.test.mjs`: 8 fast-check properties, 400 generated cases each. They cover receipt allocation and invoice settlement to the paisa, bundle piece conservation, furnace charge split, billet planning, process mass balance, margin and per-kg agreement, and price from a target margin.
- `tests/phase19-scenarios-sql.test.mjs` (3): lifecycle scenarios through the real commands, with the invariant sweep after every step.
- `scripts/verify-phase19-postgres.mjs`: native PostgreSQL, independent `psql` backends with real row locks. It runs in `npm run test:postgres` after the FS gates.
- `sql/phase19-invariants.sql`: 17 cross-domain invariants, read-only. They cover money (paid and credited amounts equal receipts and credit notes, balance within total), company isolation of child records, and metal (allocation and reservation within what exists).

**Where the invariants ran.**
- After the PGlite scenarios and after the native scenarios.
- Against hosted on 15 Dec 2026: all 17 hold, but hosted has no transactional rows yet (0 invoices, payments, dispatches, jobs, billets), so that run proves only that the sweep executes there.

**Matrix status.**
- **Verified**: a test drives the scenario through the database, valid and invalid paths.
- **Partial**: some aspects are tested, gaps named.
- The native PostgreSQL 18.3 run here passed 9/9. CI runs it on PostgreSQL 17.

| # | Scenario | Evidence | Status |
| --- | --- | --- | --- |
| 1 | Standard extrusion order | OLO stage tests (`order-lifecycle-orchestration*-sql`), `phase19-scenarios-sql` invoice → receipts to paid | Partial: no single test runs quote → cash end to end |
| 2 | New profile and die development | `order-lifecycle-orchestration-phase8-sql` custom die trial failure/approval; `phase9-die-sql` approvals need a passed trial | Verified |
| 3 | Customer drawing approval | `nov-batch3-sql` NOV-056 drawing revision; OLO phase 8 customer drawing revision | Verified |
| 4 | Quotation revision | `autopilot-batch3-sql` AP-031 requote; `quote-revision-compare` | Verified |
| 5 | Advance-payment order | `order-lifecycle-orchestration-batch3-sql` advances cover the requirement | Verified |
| 6 | Credit-limit order | `autopilot-batch3-sql` AP-032 over-limit → credit hold, approver ≠ creator, expired cover refused | Verified |
| 7 | Urgent-order insertion | `order-line-schedule-sql` urgent line; `nov-batch9-sql-c` NOV-024 | Partial: no test of re-sequencing a frozen schedule for an urgent job |
| 8 | In-house billet manufacturing | `verify-fs-postgres` cast result and melt loss; `phase6-foundry-sql` heat cost | Verified |
| 9 | External billet procurement | `fs-batch7-purchased-billet-receipt-sql`; `verify-fs-batch7-postgres` certified receipt | Verified |
| 10 | Billet chemistry failure | **`verify-phase19-postgres`** failed heat held; `fs-foundry-workstream` | Verified |
| 11 | Failed chemistry after billet issue | **`verify-phase19-postgres`**: a failing retest opens a heat recall and holds the free billets; allocated billets stay traceable | Verified |
| 12 | Heat recall after dispatch | `fs-recall-count-scrap-sql`; `phase8-quality-sql` recall on an ancestor | Verified |
| 13 | Concurrent billet allocation | **`verify-phase19-postgres`**: held race and simultaneous race, exactly one winner, counts exact | Verified (native) |
| 14 | Wrong billet diameter | **`verify-phase19-postgres`** refused, billet stays free | Verified (native) |
| 15 | Wrong alloy | **`verify-phase19-postgres`** refused, billet stays free | Verified (native) |
| 16 | Die failure | `phase9-die-sql` open failure blocks fitness, jobs and quotes at risk; `phase5-aps-sql` | Verified |
| 17 | Press breakdown | `fs-events-communication-sql` dispatcher tasks; `fs-phase4-sql` FS-26; `nov-batch5-sql` NOV-026; Phase 18 MTTR | Verified |
| 18 | Partial production | `order-lifecycle-orchestration-sql` partial QC is not completion; `phase19-scenarios-sql` | Verified |
| 19 | Multi-line production | `autopilot-batch5-operations-sql` AP-063 line dates; `order-line-schedule-sql` | Verified |
| 20 | Extrusion rejection | `task-trigger-sql` rejected inspection task; OLO phase 5 final QC rejection; `phase19-scenarios-sql` | Verified |
| 21 | Ageing failure | OLO phase 8 ageing deviation; `order-lifecycle-orchestration-phase5-sql` ageing after finishing | Partial: no hardness-failure → rework path test |
| 22 | Rework and reinspection | `department-handoff-sql` rework hands over approved kg; `inspection-plan-sql`; `guided-sop-sql` 66 | Verified |
| 23 | External finishing | `department-handoff-sql` finishing receipt → QC once; `finishing-receipts-browser` | Verified |
| 24 | Customer-owned metal | `nov-batch10-sql-c` NOV-032; `nov-batch9-sql-c` NOV-029 | Verified |
| 25 | Partial packaging | `department-handoff-sql` packed kg handed once | Partial: no split-shift partial pack test |
| 26 | Bundle splitting | `phase10-inventory-sql` retail split with kg balance; `phase19-properties` piece conservation | Verified |
| 27 | Concurrent stock allocation | `verify-fs-batch7-postgres` independent sessions commit one dispatch; `stock-production-sql` over-allocation rolls back | Verified (native) |
| 28 | Inter-warehouse transfer | OLO phase 6 finished-goods transfer (scan in, short close); `nov-batch10-sql-b` | Verified |
| 29 | Retail sale | `phase10-inventory-sql` counter sale → invoice | Verified |
| 30 | Dealer receipt | `dealer-boundary-hardening` atomic idempotent receipt; `enterprise-access-dealer-workflows` | Verified |
| 31 | Partial dispatch | `eos-batch6-core-sql` 29; `nov-batch6-sql` NOV-058 short close; `phase19-scenarios-sql` | Verified |
| 32 | Finance-blocked dispatch | `autopilot-batch3-sql` AP-032 gate-out refused under credit hold; `dispatch-reservation-availability` | Verified |
| 33 | Failed loading verification | `fs-dispatch-stream` verified loading and retry; `autopilot-batch4-sql` AP-018 refusals recorded | Verified |
| 34 | Delivery discrepancy | `nov-batch5-sql` NOV-076; `nov-batch9-sql` NOV-078; Phase 18 delivery discrepancies | Verified |
| 35 | Customer complaint | OLO phase 7 complaint flow; `autopilot-batch6-sql` AP-053 | Verified |
| 36 | Product return | `nov-batch5-sql` NOV-076 returns; `financial-closure` returned dispatches leave receivables | Verified |
| 37 | Replacement order | OLO phase 7 free replacement on its own dispatch, never invoiced | Verified |
| 38 | Credit-note issue | `credit-note-idempotency`, `credit-note-reissue`, `autopilot-batch9-sql` AP-075 | Verified |
| 39 | Bank reconciliation | `autopilot-batch3-sql` AP-024 statement import idempotent, reversed line re-receipted | Verified |
| 40 | Month-end closure | `autopilot-batch1-sql` AP-059 close by proposal, approved reopen, back-dated flags | Verified |
| 41 | Offline shop-floor capture | `fs-shop-floor-sql` offline queue sends once; `offline-transport-browser`; Phase 17 | Verified |
| 42 | Duplicate submission | `phase19-scenarios-sql` receipt retry posts once; **native** duplicate allocation; `approval-inbox-sql` | Verified |
| 43 | Network interruption | **`verify-phase19-postgres`** killed backend leaves no allocation or lock; retry succeeds | Verified (native) |
| 44 | Cross-company access | **native** foreign owner sees and allocates nothing; `phase19-scenarios-sql`; per-phase SQL tests | Verified |
| 45 | Cross-department access | **native** sales refused allocation; production refused receipts; per-phase role tests | Verified |
| 46 | Expired device/operator session | `autopilot-batch2-sql` AP-011 station session; Phase 17 sign-in expired prompt | Verified |
| 47 | Failed scheduled job | `autopilot-batch1-sql` AP-001 three failed windows alert; `autopilot-batch6-sql` AP-100 | Verified |
| 48 | Failed event delivery | `fs-events-communication-sql` dispatcher and webhook statuses; Phase 16 delivery signals | Verified |
| 49 | Backup restoration | Phase 17 local restore drill 9/9 (`12_DISASTER_RECOVERY_RUNBOOK.md` §8) | Partial: no hosted backup or drill (D-47) |
| 50 | Deployment compatibility and rollback | Phase 17 compatibility check, `check-migration-ledger`, schema contracts | Partial: no rollback drill run |

**Aspects not covered in this environment.**
- **UI behaviour.** `npm run test:browser` needs Chromium, and the CI browser job runs it. It was not run here.
- **Rollback drills.** Rollback and recovery drills are procedures owned by the owner (runbook §5, plan §3).

## Phase 20 — release gates (19–20 Dec 2026)

Branch `feat/phase20-release`, merged as PR #34 (`d7859add`) on 20 Dec 2026.

| Gate | Where | Result |
| --- | --- | --- |
| Lint, typecheck | local, 19 Dec | pass |
| Unit | CI (PR #34) | **1,528 / 1,528** (221 files) |
| Database (PGlite) | local 19 Dec and CI (PR #34) | **2,304 / 2,304** (220 files) |
| Phase 20 SQL (`phase20-acceptance-sql`) | local | 6 / 6 |
| Phase 20 unit (`phase20-acceptance-unit`) | CI | 4 / 4 (includes the §57 document check) |
| Phase 9 downtime regression (`phase9-die-sql`) | local | 8 / 8 |
| Native PostgreSQL 17 replay and concurrency | CI (PR #34) | pass |
| Database contracts | local replay on PostgreSQL 18.3 (545 files) and CI | pass; types regenerated: only `acceptance_evidence` and `acceptance_command` changed; catalogue 827 → 828 tables |
| Authority register | `npm run db:authority -- --check` | current: 2,629 functions, 1,119 triggers, 899 tables, 0 public tables without RLS |
| Migration history | `npm run db:checksums` | 543 migrations match |
| Production build and first-load budget | CI "Application checks" | pass (471 static pages generated) |
| Browser | CI (PR #34) | pass |
| Release gate, dependency audit, Vercel | CI (PR #34) | pass |

CI runs: `actions/runs/50611033547` (FS quality) and `actions/runs/50611033563` (database contracts) on ArnavJ19/ExtrusionOS.

**Not covered.** Nothing was applied to hosted (D-51), so the gates have not run against hosted data. The seven partial §54 scenarios are unchanged.
