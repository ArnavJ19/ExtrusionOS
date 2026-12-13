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

## Phase 2 — Architecture and database consolidation (13 Dec 2026, complete)

| Item | Result | Evidence |
| --- | --- | --- |
| Ownership register from the real catalog, with body fingerprints | Done | `db-authority-register.json`; counts equal the native PG17 catalog |
| Append-only, LF-only migration history | Done; first CI step | `db:checksums`, `.gitattributes` |
| Trigger firing order | Done; generated and CI-checked | `trigger-order.md` |
| Stock authority | Inventory balance must match the ledger at commit | `20261213200000`; `tests/fs-batch2-sql.test.mjs` (fails without, passes with) |
| One audit read path | `audit_trail` view; Audit Logs page and export use it | `20261213300000`; schema contract |
| Notifications/tasks | Measured: second scheduling window re-raised 0 of 24 notifications across 432 job runs | `03` |
| Dispatcher | Chain guarded by contract (36/36 jobs reachable) | `sql/fs-schema-contracts.sql` |
| CRLF defect | One function built differently on Windows; fixed at the source | `02`, D-06 |
| Shared finished-lot dispatch defect | Fixed | `20261213400000`; native batch 10 passes |
| Native PostgreSQL 17 | All 10 batches pass for the first time (519 migrations) | `08` |
| Deferred | Folder moves (D-01); dispatcher rewrite (no behaviour gain) | `02` |
