# 07 — Implementation progress

Branch `feat/final-consolidation`. Each entry names its evidence. Nothing here is applied to hosted Supabase or deployed.

## Phase 1 — Critical stabilisation (13 Dec 2026)

| Item | Result | Evidence |
| --- | --- | --- |
| AUD-001 chemistry audit evidence | Fixed | Migration `20261213100000`; PGlite test fails without it and passes with it; native PG17: two overlapping backends → 1 row, 1 audit |
| AUD-005 AP-028 calendar flake | Fixed (test defect) | `tests/autopilot-batch2-sql.test.mjs` |
| AUD-006 first-load budget | Fixed; all 6 routes within 400 KiB | `scripts/check-first-load-budget.mjs`, `09` |
| AUD-008/009 duplicate status messages | Fixed in code; browser check pending | `components/modules/autopilot-batch7/{delay,statements}.tsx` |
| AUD-010 obsolete docs | Fixed | `README.md`, `docs/ARCHITECTURE.md` §1–2 |
| AUD-004 branch protection | Ruleset prepared; owner to apply | `.github/rulesets/main-release-protection.json` |
| Native verifiers vs superseding rules | Batch 1 (guard wording), batch 4 (stock-correction maker-checker), batches 7/10 (over-allocation wording) updated. Every control is still asserted. | `scripts/verify-fs-*.mjs` |
| PGlite database layer | 2,197 / 2,197 pass | `08` |
| Open | AUD-002 types (local Supabase stack), AUD-007 overflow and browser layer, native batches 6–10 (run in progress) | `16` |

## Phase 2 — Architecture and database consolidation (13 Dec 2026, in progress)

| Item | Result | Evidence |
| --- | --- | --- |
| Function/trigger/table ownership registry from the real catalog | Done | `scripts/generate-db-authority-register.mjs`, `db-authority-register.json`; counts equal the native PG17 catalog |
| Append-only migration history with checksums | Done; CI step added | `scripts/check-migration-checksums.mjs`, `supabase/migration-checksums.json` |
| Register freshness check in CI | Done | `.github/workflows/fs-quality.yml` (database job) |
| Security-definer exposure | 485 callable by `authenticated`, 8 by `anon`; the 8 reviewed as by design | `03` |
| Competing writers identified | Audit (2 live mechanisms + 1 dead table), notifications (83 writers), tasks (45), stock balances outside the ledger, trigger stacks (`production_jobs` 49) | `03` |
| Domain map for batch-named code | Done; physical moves deferred until D-01 | `02` |
| Unit tests for the tooling | 5 / 5 pass | `tests/migration-tooling.test.mjs` |
| Not started | Consolidating the competing writers themselves (stock, audit, notifications, tasks), trigger-order documentation, RPC input/output contracts, same-company FK enforcement review, date/precision standards | `02` backlog |
