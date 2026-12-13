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
