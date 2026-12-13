# 08 — Test and regression register

Branch `feat/final-consolidation`, 13 Dec 2026, Windows 11, Node 22.20.0. Logs were kept in the session scratchpad, not committed.

## Gate results

| Gate | Command | Result |
| --- | --- | --- |
| Install | `npm ci` | pass |
| Lint | `npm run lint` | pass (0 errors) |
| Typecheck | `npm run typecheck` | pass |
| Unit | `npm run test:unit` | pass: 1,429 / 1,429 |
| Runtime dependency audit | `npm audit --omit=dev --audit-level=high` | pass: 0 vulnerabilities |
| Production build | `npm run build` (Turbopack) | pass |
| First-load budget | `node scripts/check-first-load-budget.mjs` | pass, all 6 routes (see `09`) |
| Database (PGlite) | `npm run test:database` | running at checkpoint; see `16` |
| Native PostgreSQL 17 | `npm run test:postgres` (Docker `postgres:17`) | **open**. See below. |
| Browser | `npm run test:browser` | not run in this pass |
| From-empty replay | `npm run test:replay` | 516 migrations + 2 baselines replayed cleanly on native PG17 as the first step of `test:postgres` |
| DB contracts / types | `npm run db:replay`, `npm run db:contracts` | not run: needs the local Supabase stack |

## Native PostgreSQL 17 runs

| Run | Outcome | Cause | Action |
| --- | --- | --- | --- |
| 1 | Container rejected | Node's `spawnSync('docker')` returns `ENOENT` on this Windows machine | Run with `FS_REPLAY_DOCKER_BIN` set to the full `docker.exe` path |
| 2 | Batch 1 failed at `/latest chemistry/` | The AUD-001 audit assertion **passed** (two overlapping backends → 1 row, 1 audit). The release guard still refused release, but its wording changed in `20261201200700` | Regex accepts the superseding wording; the status-unchanged assertions that follow are kept |
| 3 | Batches 1–3 passed; batch 4 failed | `post_inventory_adjustment` now needs independent approval above the company threshold (`20261206120000`, default 0). The fixture predates this rule. | Fixture sets a synthetic threshold of 5 for its own company; the maker-checker rule is unchanged |
| 4 | Infrastructure timeout | `docker exec` exceeded its 180 s limit while the PGlite suite ran in parallel | Re-run on its own |

Measured in run 3:
- Batch 1: 15 roles, 17 identities, 204 direct audit-table refusals, overlapping backends `[1694,1696]`, 1 duplicate-submission row, 1 audit
- Batch 2: 3,672 direct-mutation refusals, 459 RPC input/role checks
- Batch 3: storage RLS (306 checks), nitriding concurrency, invitation rotation

## Regression tests added or changed

| Test | Change | Proves |
| --- | --- | --- |
| `tests/fs-foundry-workstream.test.mjs` | Audit-row assertions for recording and approval | Fails with the AUD-001 migration removed and passes with it (checked both ways) |
| `tests/autopilot-batch2-sql.test.mjs` | AP-028 edit date derived from the proposal; asserts `edited_fields = ['scheduled_for']` | No dependency on the day of the week |
| `scripts/verify-fs-postgres.mjs` | Superseding guard wording | Release still refused for a failed latest sample |
| `scripts/verify-fs-batch4-postgres.mjs` | Synthetic stock-adjustment threshold | The unit race is tested without bypassing maker-checker |
