# 11 — Migration and deployment plan

**Phase 17 (§52), 15 Dec 2026.** This covers how a release reaches production, how it is checked, and how it is rolled back. Recovery from data loss is in `12_DISASTER_RECOVERY_RUNBOOK.md`.

## 1. Order of a release

1. **Gates on the branch:**
   - `npm run lint`, `npm run typecheck`, `npm run test:unit`, `npm run test:database`, `npm run build`;
   - `npm run db:checksums` (every migration is LF and matches its recorded hash);
   - CI: database contracts, PostgreSQL 17 replay, browser tests and the release gate.
2. **Owner approval** for each migration (the D-numbers in `14_BUSINESS_POLICY_DECISIONS.md`).
3. **Backup before applying:** run `scripts/dr/backup-database.mjs` and record the receipt (runbook §4). With no provider backup on the Free plan, this copy is the way back.
4. **Apply the migrations to hosted, oldest first.**
   - Take each file from the committed git blob (LF), never from a Windows working copy (the CRLF defect, D-06).
   - Each file runs in its own transaction. The hosted ledger records the apply time as the version, so it does not match the file name.
5. **Verify on hosted:** the phase's tables, row-level security, grants and guards, plus `/settings/continuity` → "Database has every function the application calls".
6. **Deploy the application** by merging to `main`; Vercel builds it. Check `/settings/about` (release identity) and `/settings/system-health`.

Apply migrations **before** the application that needs them. Every page that calls a new command says "This needs the database upgrade … to be applied first" when the function is missing. The continuity page lists any function that is missing.

## 2. Compatibility checks

| When | Check | Where |
| --- | --- | --- |
| Before apply | Ledger matches the checkout | `node scripts/check-migration-ledger.mjs --ledger <export.json>` (local files only; export with `sql/export-migration-ledger.sql`) |
| Before deploy | Hosted has the functions and columns the build needs | `node scripts/check-hosted-schema-contract.mjs` (reads `lib/deployment/schema-contract.ts`) |
| Running | Functions the deployed build calls that the database lacks | `/settings/continuity` (`COMPATIBILITY_FUNCTIONS` in `lib/continuity/continuity.ts`) |
| In CI | Generated types and catalogue match the replayed chain | `database-contracts` job, `sql/fs-schema-contracts.sql` |

## 3. Rollback

| Failure | Action | Time |
| --- | --- | --- |
| Application deploy is broken | In Vercel → Deployments, promote the previous production deployment, or `vercel promote <url>` / `vercel rollback`. | Minutes |
| Migration failed while applying | Nothing to undo: the file's transaction rolled back. Fix the file in a new commit and apply again. | — |
| Migration applied but wrong | Write a corrective forward migration. Do not drop tables or columns, and do not delete history (CLAUDE.md §5.3). If the application that matches it must go back, promote the older deployment only when the continuity page shows no missing function. | Hours |
| Data lost or corrupted | Restore from backup (runbook §5). | Up to the RTO |

Record a rollback drill on `/settings/continuity/drills` ("Deployment rollback"). Run it at least twice a year:
1. Promote the previous deployment on a preview or production alias.
2. Check `/settings/about` and the continuity page.
3. Promote the current deployment back.
4. Record the times.

## 4. Pending applies (as of 15 Dec 2026)

| Migration | Decision |
| --- | --- |
| `20261216100000` Phase 15 security | D-41 |
| `20261216200000` Phase 16 performance | D-44 (quiet window: about 1,000 policy rewrites and 400 indexes in one transaction) |
| `20261216300000` Phase 17 continuity | D-46 |
| Fenestration chain (main checkout) | D-01 |

## 5. Pending applies (as of 19 Dec 2026, Phase 20)

Hosted ledger: 571 entries, latest Phase 14 review fix. Apply in this order. Each migration needs its own approval.

| Order | Migration | Decision | Depends on |
| --- | --- | --- | --- |
| 1 | `20261216600000` Phase 9 downtime fix | D-51 | Phase 9 (applied) |
| 2 | `20261216100000` Phase 15 security | D-41 | — |
| 3 | `20261216200000` Phase 16 performance | D-44 (quiet window) | — |
| 4 | `20261216300000` Phase 17 continuity | D-46 | — |
| 5 | `20261216400000` Phase 18 KPIs | D-49 | — |
| 6 | `20261216500000` Phase 20 gates | D-51 | Phases 15 (`p15_security_checks`), 16 (`operational_incidents`), 17 (`continuity_drills`) |
| — | Fenestration chain (main checkout) | D-01 | fix `20261213060000` first |

After step 6:
1. Set the Vercel variables (D-52) and deploy `main`.
2. On `/settings/go-live`, record the engineering results for the deployed commit and have a second owner or admin confirm them.
