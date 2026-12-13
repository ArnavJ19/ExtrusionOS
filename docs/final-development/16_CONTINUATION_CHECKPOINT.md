# 16 — Continuation checkpoint

**As of:** 13 Dec 2026 (IST), commit `aa66f01f` and later on `feat/final-consolidation` (worktree `.worktrees/final-dev`). Not pushed. Nothing applied to hosted Supabase.

## Why execution stopped here

The parallel Phase 0 domain audit (11 read-only agents) ended with no results because the account's usage limit was reached. Phase 1 continued inline. The full directive (Phases 2–20) is far larger than one session and was **not** carried out. No completion is claimed for it.

## Done (with evidence)

- AUD-001 root-caused and fixed (`20261213100000_aud001_chemistry_audit_evidence.sql`). PGlite regression and native PG17 concurrency both show 1 row and 1 audit.
- AUD-005, AUD-006, AUD-008, AUD-009 fixed. AUD-010 README rewritten.
- AUD-004 ruleset prepared, not applied.
- Lint, typecheck, 1,429 unit tests, runtime audit, production build and first-load budget pass.
- Registers `00`, `01`, `06`, `08`, `09`, `14`, `16` and `requirements-register.json` written.

## Phase 2 status

The authority register, migration checksums, domain map and ARCHITECTURE rewrite are done (`02`, `03`, `07`). The consolidation work itself has **not** started; it is the backlog in `02`, starting with stock authority. The PGlite database layer passed 2,197/2,197.

## Exact next actions, in order

1. Re-run `npm run test:postgres` **on its own** with `FS_REPLAY_SQL_TIMEOUT_MS=600000` (nothing else using the CPU):
   `docker run -d --name extrusionos-fs-replay --label codex.fs-replay=true -e POSTGRES_PASSWORD=fs_local_test -e POSTGRES_DB=fs_replay postgres:17`, then
   `FS_REPLAY_DOCKER_BIN="C:/Program Files/Docker/Docker/resources/bin/docker.exe" FS_REPLAY_DOCKER_CONTAINER=extrusionos-fs-replay npm run test:postgres`.
   Fix batches 4–10 failures that come from superseded fixtures. Do not weaken real controls. Recreate the container before each run, because the replay needs an empty database.
2. Run `npm run test:browser` (`npx playwright install chromium` once), then check AUD-007 overflow at 375 px and the AUD-008/009 single announcement in the browser.
3. AUD-002: start the local Supabase stack as in `database-contracts.yml`, then run `npm run db:replay`, `sql/database-contracts.sql` and `node scripts/generate-db-contracts.mjs`. Commit regenerated types if they drift.
4. Phase 0: run the domain audit again (the script is saved under the session's workflow scripts as `extrusionos-phase0-discovery`) and fill rows `00`/`requirements-register.json` from it.
5. Phase 2 consolidation, backlog item 1 (stock authority): route the non-ledger balance writers listed in `03` through the ledger posting functions, with PGlite and native concurrency tests.

## Owner decisions blocking release

See `14_BUSINESS_POLICY_DECISIONS.md`: D-01 (merge the uncommitted fenestration work in the main checkout), D-02 (apply the ruleset), D-03 (repository visibility), D-04 (apply the AUD-001 migration to hosted).

## Files changed on this branch

`supabase/migrations/20261213100000_aud001_chemistry_audit_evidence.sql` (new), `tests/fs-foundry-workstream.test.mjs`, `tests/autopilot-batch2-sql.test.mjs`, `components/modules/autopilot-batch7/delay.tsx`, `components/modules/autopilot-batch7/statements.tsx`, `scripts/check-first-load-budget.mjs`, `scripts/verify-fs-postgres.mjs`, `scripts/verify-fs-batch4-postgres.mjs`, `README.md`, `.github/rulesets/main-release-protection.json` (new), `docs/final-development/*` (new).
