# 01 — Current state audit

**Date:** 13 December 2026 (IST)
**Branch:** `feat/final-consolidation`, worktree `.worktrees/final-dev`, cut from `main` at `f8c39312`.
**Previously audited baseline:** `a5dd3be0`. `f8c39312` adds only the readiness audit document, `.gitignore` entries and `.claude/launch.json` on top of it.

## Repository facts (measured at the branch point)

| Item | Value |
| --- | --- |
| SQL migrations | 516 in `supabase/migrations/`, plus `schema.sql` and `rls.sql` baselines |
| Test entry points | 481 `tests/*.test.mjs` + 2 `lib/systems-configurator/__tests__/*.test.ts` |
| Pages | 563 `page.tsx` files under `app/` |
| CI workflows | `fs-quality.yml` (lint, typecheck, build, budget, unit/database/browser, audit, PostgreSQL 17, release gate) and `database-contracts.yml` |
| GitHub repository | **public**; `main` has **no branch protection** (API returned `Branch not protected`) |

## Work outside this branch

The main checkout (`C:\Users\arnav\OneDrive\Desktop\ExtrusionOS`) holds **225 uncommitted changes**: about 56 modified files and many new routes in the systems configurator, fenestration, customer projects, portal and fabrication. There is also a `fenestration-handover-2026-12-13` bundle in `audit-output/`. This is someone's in-flight work and it was deliberately **not** brought into this branch. Merging the two needs a decision from its owner (see `14_BUSINESS_POLICY_DECISIONS.md`, D-01).

## Baseline AUD findings reproduced against the current HEAD

| ID | Historical observation | Reproduced now? | Evidence |
| --- | --- | --- | --- |
| AUD-001 | Concurrent chemistry submissions: one chemistry row, zero `foundry_chemistry_recorded` audits | **Yes, reproduced.** | Root cause: `20261201200700_fs_foundry_chemistry_and_release.sql` replaced `private.record_foundry_chemistry_test` / `approve_foundry_chemistry_test` with `write_foundry_chemistry` / `review_foundry_sample`, and neither writes `audit_logs`. All chemistry paths lost audit evidence. |
| AUD-002 | Generated types differ from the replayed database | Not yet re-run. Needs the local Supabase stack (`db:replay`, `db:contracts`). | — |
| AUD-003 | Overall CI release gate failing | Partly. Local lint, typecheck, 1,429 unit tests and `npm audit --omit=dev` pass. The native PostgreSQL gate failed (AUD-001 plus a stale assertion). | `08_TEST_AND_REGRESSION_REGISTER.md` |
| AUD-004 | `main` unprotected | **Yes.** | GitHub API, 13 Dec 2026 |
| AUD-005 | AP-028 die-service proposal `edited` vs `accepted` | **Yes, test defect.** | The test edited the date to "today + 2". When that equals the proposal's next-working-day date (weekend runs), the command correctly records `accepted`. The product behaviour is right; the fixture was calendar-dependent. |
| AUD-006 | First-load budget measurement failure | Script was brittle: it sliced `page_client-reference-manifest.js` as text. | Rewritten; see progress log. |
| AUD-007 | Horizontal mobile overflow | Not yet reproduced (needs a browser run of the signed-in fixtures). | Open |
| AUD-008 | Duplicate delay-notice status messages | **Yes.** | `components/modules/autopilot-batch7/delay.tsx`: `apWrite(..., setNote, ok)` set the card's `role=status` note and `onChanged(ok)` set the list's note with the same text, so two identical live regions showed while the list refetched. |
| AUD-009 | Duplicate monthly-statement status messages | **Yes**, same pattern. | `components/modules/autopilot-batch7/statements.tsx` |
| AUD-010 | Obsolete root architecture and setup documentation | **Yes.** | `README.md` described multi-tenant sign-up, the V1 module list and `schema.sql`-only setup |

## Security observations (no values reproduced)

A scan of all reachable Git history for common credential shapes (Supabase JWT and `sb_secret_` keys, Resend, NVIDIA, GitHub tokens, Postgres URLs with passwords, Meta access tokens) found no live credentials. The only hits were a `sb_secret_fixture…` test value in `tests/deployment-schema-contract.test.mjs`, SHA-256 digests in an evidence manifest and PNG base64 data. Only `.env.example` and `.env.staging-e2e.example` are tracked. This was a pattern scan, not a full secret-scanning service; see `06_SECURITY_AND_ACCESS_MATRIX.md`.

## Not yet audited in this pass

The domain-by-domain requirements audit (Phase 0 matrix) was started as a parallel read-only workflow. **All 11 auditors ended without results because the account usage limit was reached.** The matrix in `00_MASTER_REQUIREMENTS_MATRIX.md` therefore covers the stabilisation findings only, and every domain row is marked `not re-audited`. Historical batch reports remain unverified claims until that audit runs.
