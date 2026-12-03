# November audit remediation

Development checkout: `.worktrees/codex-v1`, advanced from `7de3985` to the current `3bd03b4` baseline before repairs. Existing KPI work was preserved and reconciled with the navigation registry. The original overlapping work remains in the named `codex-preserve-before-audit-remediation` stash. No production data has been corrected or deleted.

## Changes

| Finding | Candidate repair |
| --- | --- |
| Runtime dependencies | Next.js and its lint configuration updated to 16.4.6; Zod updated to 4.6.7 with compatible forms resolver and validation call-site migration; compatible transitive security updates applied. Runtime audit reports zero vulnerabilities. |
| Foundry mass | Cast result transaction rejects outputs plus theoretical rejects plus dross exceeding charged metal. Dross is deducted in recorded melt loss. Missing/invalid charge and non-finite measurements are rejected. |
| Production completion | Completion and output-correction checks use issued/consumed billets. Completion consumes only issued billets; unused allocated billets retain their allocation. |
| Chemistry | A database constraint rejects empty, non-numeric, negative and over-100% compositions on insert/update, including approval. Release excludes impossible historic compositions. Historic records remain intact. |
| Bank direction | Explicit credit/deposit and debit/withdrawal markers; conflicting suffixes/signs and unknown markers produce row errors. |
| Bank deduplication | Unreferenced rows use file fingerprint plus line occurrence. Durable references retain deduplication; exact file replay remains idempotent. Imports serialize per company. |
| Invitation policy | Signup component path removed, onboarding route refuses unprovisioned users, authenticated company-bootstrap execution revoked in migration. Provider change pending dashboard access. |
| Reserved stock | Snapshot derives open reservations net of consumption, includes remaining free quantity in partially reserved batches, and excludes dealer-owned material from company stock. |
| Packaging stock | Purchase quantity changes update packaging stock transactionally. Consumption/restores project to central inventory. Reversing consumed stock and unit mismatch are refused. Rate-only edits do not add stock. |
| QR camera | Camera allowed only on same-origin `/scan` and `/mobile/scan`; other routes retain camera denial. |

## Verification

- Eight audit regression checks passed against the full migration chain with production transaction guards enabled; expanded checks cover packaging consumption, restore, purchase reversal, valid chemistry recording/approval and refusal to approve a pre-existing 120% composition.
- Sixteen combined audit/Autopilot helper checks passed after Zod migration.
- Chromium synthetic-camera test passed for both scanner routes and denied access on the dashboard.
- `npm audit --omit=dev --json`: zero vulnerabilities. Development-only audit still reports moderate minimatch-chain advisories.
- Final typecheck and lint passed after the compatibility corrections; lint reports zero errors and six existing warnings. `git diff --check` also passed.
- Full suite completed: 3,378 tests, 3,351 passed and 27 failed. All failing groups were repaired and rerun: 135 tests passed, zero failed (`audit-remediation-regressions.log`). Failures covered obsolete Zod internal access, deterministic PostgreSQL identifiers rejected by Zod 4's RFC UUID validator, collapsed workspace fixtures, and missing router/server-action fixture boundaries. The full suite was not rerun after these targeted corrections.
- `npm run build -- --webpack` passed with exit code 0, including TypeScript, all 253 pages, optimization and build traces (`audit-remediation-build-complete.log`). Default Turbopack failed while connecting to a CSS worker, both restricted and unrestricted. The supported webpack build supplies the successful production-build evidence.

## Hosted acceptance and historical data

The initial hosted check found no Batch 3 bank tables/import routine. On the authorized release recheck, Batch 3 parts 01-07 and Supabase schedules had been applied by intervening work. The repair prerequisites were therefore available. Public Auth settings still returned `disable_signup: false` at the release recheck.

The standalone `audit_revoke_self_service_onboarding` migration was applied through Supabase MCP. It revokes public, anonymous and authenticated execution of both onboarding routines. Hosted verification confirms anonymous and authenticated execution is false and service-role execution remains true. The same revocations are included in the local integrity repair migration.

All three prepared repair migrations were applied through Supabase MCP to `pkawmdxtmsdgigsehcmb`:

| Hosted version | Migration |
| --- | --- |
| 20261111181433 | audit_integrity_repairs |
| 20261111181450 | audit_stock_reservation_snapshot |
| 20261111181459 | audit_packaging_consumption_projection |

Hosted checks confirm the cast guard, issued-billet completion basis, chemistry constraint, packaging trigger/purchase guard, occurrence-based bank deduplication and open-reservation snapshot. A 120% composition returns false from the database validator and a 100% composition returns true. All eight affected tables retain RLS; the five checked private repair routines are not executable by anonymous or authenticated clients.

Historical checks returned zero impossible chemistry records, zero casts whose good output plus dross exceeds charge, and zero mismatched joined packaging balances. Hosted bank statements and lines were both empty, so no historical bank receipts needed recovery there. These are catalog/data checks, not signed-in operator or physical acceptance.

Vercel CLI was authenticated by the user and linked to `omalco-extrusion-erp`. `.vercelignore` excludes local environment files, build directories and audit/test artifacts. Vercel's Hobby plan rejected the duplicate hourly schedule, so `vercel.json` now relies on the already-active Supabase `autopilot-hourly`, `autopilot-nightly` and `autopilot-morning` schedules, verified at the same cron expressions and calling `private.ap_jobs_run` directly. The production build is in progress.

The Vercel build completed successfully as deployment `dpl_3T3uiWDSuyMDLHpGaudZiBAPPuD1`, but the live login check returned HTTP 500: `Missing NEXT_PUBLIC_SUPABASE_URL`. The project had no production environment variables configured. Production was rolled back successfully to `dpl_7RA9L5Ljz1Hi3RP7aq9vqz4kFbAn` while correcting configuration. The repaired application is therefore not the active production release.

On 12 November 2026 the user explicitly authorized all three Supabase values. They were added to the named Vercel Production environment: URL and publishable key as Config (Vercel rejects Secret for NEXT_PUBLIC variables), service-role key as Secret. Values were passed via stdin without printing them.

Deployment `dpl_FczWG8oHHVnuPJcoTc38Vt8rUqUF` built successfully with Next.js 16.4.6 and all 253 pages, then was explicitly promoted after the earlier rollback had left the new deployment unaliased. A direct deployment login check returned HTTP 200 before promotion. After promotion, `scripts/verify-audit-production.mjs` passed against `https://omalco-extrusion-erp.vercel.app`: login HTTP 200 with no signup link; signup HTTP 307 to login; scanner routes carry camera=(self), other checked routes deny camera; client scripts reference the repaired Supabase project. Signed-out scanner/dashboard requests redirect to account-unavailable; signed-in operator and real-device acceptance remain separate.

The application repairs are now active in production. The provider check still reports disable_signup=false; the manual provider setting below remains outstanding.

Provider signup must still be disabled and rechecked. The user requested manual instructions for this remaining setting. In Supabase project AlExMS, open Authentication > Sign In / Providers, turn off Allow new users to sign up, and save. The available Supabase MCP tools do not expose Auth provider configuration updates.

Historical impossible casts/chemistry, dropped bank receipts and packaging discrepancies need source-document/physical reconciliation. These migrations intentionally do not invent corrections to historical evidence or opening balances. Unreferenced transactions in different overlapping files are retained for receipt review, rather than silently collapsed. Alloy-specific chemistry specifications and measured rejected-billet weights remain separate capabilities from the impossible-total repair.

Before hosted release, verify invited and suspended staff, uninvited accounts, real phone scanning, concurrent completion/imports, and historical material balances in the intended environment.
