# 16 — Continuation checkpoint

**As of:** 13 Dec 2026 (IST), commit `aa66f01f` and later on `feat/final-consolidation` (worktree `.worktrees/final-dev`). Not pushed. Phases 8–14 are applied to hosted Supabase (Phases 12–14 on 15 Dec 2026).

## Why execution stopped here

The parallel Phase 0 domain audit (11 read-only agents) ended with no results because the account's usage limit was reached. Phase 1 continued inline. The full directive (Phases 2–20) is far larger than one session and was **not** carried out. No completion is claimed for it.

## Done (with evidence)

- AUD-001 root-caused and fixed (`20261213100000_aud001_chemistry_audit_evidence.sql`). PGlite regression and native PG17 concurrency both show 1 row and 1 audit.
- AUD-005, AUD-006, AUD-008, AUD-009 fixed. AUD-010 README rewritten.
- AUD-004 ruleset prepared, not applied.
- Lint, typecheck, 1,429 unit tests, runtime audit, production build and first-load budget pass.
- Registers `00`, `01`, `06`, `08`, `09`, `14`, `16` and `requirements-register.json` written.

## Phase 2 status

Complete (see `02`, `03`, `07`). Native PostgreSQL 17 passes all 10 batches; PGlite 2,204/2,204.

## Phase 3 status

Implemented on this branch, not applied to hosted (D-10): `20261213500000` (event correlation, causation, version, failed-emit reconciliation), `20261213600000` (preparation deadlines, `/production/preparation`), `20261213700000` (new RFQ, value addition and loading-completed handoffs). Matrix and §11 lifecycle in `10_DEPARTMENT_HANDOFF_MATRIX.md`. Open policy: D-09.

## Phase 4 status

Implemented on this branch, not applied to hosted (D-12): `20261213800000` adds photo, document, signature and QR-scan evidence, calibrated-instrument measurements, mandatory waiting periods, conditional and parallel steps, a qualification gate on plans and the 36-area coverage register (`/tasks/procedures/coverage`). No procedure content or operating parameter was invented; every area without an approved Omalco procedure stays "missing" (D-11). See `07` for the §13 capability table.

## Phase 5 status

Implemented on this branch, not applied to hosted (D-14): `20261213900000` adds the optional frozen schedule with manager-approved reschedule requests, the weekly capacity forecast with bottleneck per resource, and die-failure, billet-shortage and delivery-date scenarios; `/production/aps`. Open policy and gaps: D-13 and the Phase 5 table in `07`.

## Phase 6 status

Implemented on this branch, not applied to hosted (D-16): `20261213950000` adds actual heat costing with maker-checker standards and one-time credits, and the charge-advisor inputs; `/foundry/costing`, `/foundry/charge-advisor`. P6-F1 (purchase prices on metal lots readable by foundry roles) is fixed by `20261215200000`, not yet applied to hosted. Open: D-15 valuation policy, contamination and furnace capacity in the advisor.

## Phase 7 status

Implemented on this branch, not applied to hosted (D-18): `20261214100000` adds recipe scope and approved limits, `mes_command` (job record, recipe deviations and scope, device list and mode), six device kinds, simulated/commissioned mode, device health and refusal logging. The edge agent now spools to disk and replays, and reads CSV files and Modbus TCP (read only). Open: D-17 (recipe second approver, OPC UA/MQTT, commissioning records).

## Phase 8 status

Implemented on this branch and applied to hosted 14 Dec 2026: `20261215100000` adds the material-release decision over every existing hold, customer / drawing-revision / supplier / identity restrictions enforced at every movement, concessions with a second approver, five genealogy sources, the descendants read, SPC capability gating, first-pass yield and Pareto, and the engineering-document register. Open: D-19, customer-owned metal and replacement material in the lineage.

## Phase 9 status

Implemented on this branch and applied to hosted 14 Dec 2026 (D-23): `20261215300000` adds the die engineering passport, press/alloy/billet approvals, dimensional observations, die failures, die fitness with planned-job and quotation risks, maintenance work orders from every source with technician assignment, condition rules with a second approver, and reliability (MTBF, MTTR, repeat faults, recovery trends, nitriding interval recommendations). Pages: `/dies/[id]/passport`, `/dies/conditions`, `/maintenance/work-orders`, `/maintenance/reliability`.

## Phase 10 status

Implemented on this branch and applied to hosted 14 Dec 2026 (D-26): `20261215400000` re-audits §29–31 and adds, without a second ledger: a register of the 17 stock states against the record and ledger that hold each, a by-site matrix, a bundle database with measured and theoretical kg side by side, a report-only integrity scan (negative balances, ledger drift, over-allocation, possible duplicate movements, ownership disagreements, unknown positions, weight outside tolerance, stale transfers), a commit-time guard that refuses any outflow leaving a ledger account negative, retail counter sites (Om Udyog) designated by owner or admin, and a trace and reconciliation from factory bundle through transfer, receipt, split to single pieces, counter sale, invoice and payment. Pages: `/inventory/authority`, `/inventory/authority/bundles`, `/inventory/authority/integrity`, `/inventory/retail`, `/inventory/retail/[id]`. Open: D-24, D-25.

## Phase 11 status

Implemented on this branch and applied to hosted 14 Dec 2026 (D-30): `20261215500000` re-audits §32–36 and connects the four authority types that were recorded but not enforced (discount at quotation approval, payment through payment releases, quality concessions, price-floor exceptions), adds payment releases with maker-checker, expiry, rejection reasons and emergency releases reviewed by another person, a coverage and escalation view with policy history per type, a per-order metal exposure register that keeps acceptance, advance, reservation and price protection apart, and profit by 12 dimensions from the existing job costing. Pages: `/vendors/payment-releases`, `/settings/authority/coverage`, `/insights/metal-exposure/register`, `/insights/costing/profit/by`. Open: D-27, D-28, D-29.

## Phase 12 status

Implemented on this branch; applied to hosted 15 Dec 2026, ledger 20261215092425 (D-32): `20261215600000` re-audits §37–39. The existing autopilot (36 scheduled jobs, 14 proposal types, 29 exception types, alerts, digests, two assistants) is kept as the only engine; one framework read places all of it in 15 domains with job freshness, 18 deterministic recommendation detectors return the ten fields §38 requires (money kinds only for owner, admin and accounts), owner thresholds are audited, and a governance read covers provider configuration, assistant audit history, human review of proposals and the decisions no model may take with the control holding each. Pages: `/insights/intelligence`, `/insights/intelligence/recommendations`, `/ai/governance`. Open: D-31, D-32.

## Phase 13 status

Implemented on this branch; applied to hosted 15 Dec 2026, ledger 20261215092441 (D-34): `20261215700000` re-audits §40–44. 22 workspaces over the 15 roles (`/workspace`, `/workspace/[key]`), each answering what needs attention, what is assigned, blocked, overdue, what evidence is missing, what waits for my decision, and the next action; the dashboard opens with the person's workspace. Owner/admin assign workspaces on `/settings/workspaces` (audited, no added permission). `/insights/control-tower` shows 19 drillable metrics in explicit states (measured, measured zero, not recorded, unavailable, restricted). Floor stations link shift handover in English and Hindi; four overflow-prone tables fixed and guarded by a test. Open: D-33, D-34.

## Phase 14 status

Applied to hosted 15 Dec 2026: `20261215800000` (ledger 20261215092452, D-36) and the review fix `20261215900000` (ledger 20261215093203, D-37). `20261215800000` re-audits §45 (`04_CONFIGURATOR_ENGINEERING_AUDIT.md`).
- `/systems-configurator/integrity` checks every live configuration against the controlled profile, drawing, hardware, glass, quotation, customer and order records.
- `/systems-configurator/projects/[id]/integration` maps one configuration onto the 16 §45 integrations.
- Advanced engineering stays in the fenestration workstream (D-01).
- Apply approved (D-36); kg/m tolerance D-35.


## Phase 15 status

Implemented on `feat/phase15-security`, not applied to hosted (D-41). Migration `20261216100000` does three things:
- removes signed-out (`anon`) table and sequence privileges, now and by default;
- adds `private.p15_security_checks()` (10 checks, shown on `/settings/security/verification`);
- adds the §48 audit catalogue and coverage (`/settings/security/audit-coverage`): it attaches the generic history trigger to 47 untraced consequential tables and makes 2 evidence tables append-only.

§47 report: `05_REPOSITORY_SECURITY_REPORT.md`. No credential was found in the tree or the history. The repository is public (D-40).

## Phase 16 status

Implemented on `feat/phase16-performance`, stacked on Phase 15; not applied to hosted (D-44). Migration `20261216200000` does four things:
- rewrites row-level policies to read the session helpers once per statement;
- indexes foreign keys to business records;
- adds 21 live health signals and two structural checks (`/settings/system-health`) and RPC latency (`/settings/system-health/latency`);
- adds an incident register (`/settings/system-health/incidents`).

On the application side, data polls pause in hidden tabs and server events are logged as structured JSON. The measurements are in `09_PERFORMANCE_BENCHMARKS.md`.
## Phase 17 status

Implemented on `feat/phase17-continuity`, stacked on Phase 16; not applied to hosted (D-46). §52 re-audited; see `12_DISASTER_RECOVERY_RUNBOOK.md` and `11_MIGRATION_AND_DEPLOYMENT_PLAN.md`.
- Migration `20261216300000`: append-only backup receipts and recovery drills (measured RPO/RTO, second-person review), 12 continuity signals, runtime compatibility check. Pages `/settings/continuity`, `/backups`, `/drills`.
- Scripts `scripts/dr/`: encrypted database backup, encrypted storage backup with `--verify`, restore drill into an empty local database (9 checks). A local PostgreSQL 18.3 drill passed 9/9.
- Offline queue: sign-in-expired prompt; another employee's queued entries are counted, never shown.
- Objectives RPO 15 min / RTO 2 h are proposed (D-45) and **not demonstrated**. Hosted is on the Supabase Free plan: no provider backup, no point-in-time recovery (D-47).

## Phase 18 status

Implemented on `feat/phase18-kpi`, stacked on Phase 17. Not applied to hosted (D-49); definitions await owner review (D-48).
- `lib/kpi/dictionary.ts`: 88 KPIs with all twelve §53 fields, mirrored by `private.p18_kpi_dictionary()`. `17_KPI_DICTIONARY.md` is generated by `scripts/kpi/dictionary-doc.mjs --write`.
- Migration `20261216400000`:
  - corrected shipment and receivable rules;
  - OEE from press run segments, gated on 95 % coverage;
  - 29 department KPIs through `public.kpi_command`;
  - the KPI workspace and control tower read the canonical figures.
- Pages `/insights/kpis/dictionary`, `/insights/kpis/dictionary/[key]` and the CSV export `/api/reports/kpi-dictionary/export`.

## Phase 19 status

Implemented on `feat/phase19-validation`, stacked on Phase 18. No migration.
- §54 matrix in `08_TEST_AND_REGRESSION_REGISTER.md`: 43 scenarios verified, 7 partial.
- Native verifier `scripts/verify-phase19-postgres.mjs` (9/9 on PG 18.3; CI on PG 17).
- Properties `tests/phase19-properties.test.mjs` (8 × 400).
- Invariants `sql/phase19-invariants.sql` (17; hosted holds but has no transactional rows).
- Scenarios `tests/phase19-scenarios-sql.test.mjs` (3).

## Exact next actions, in order

1. Run `npm run test:browser` (`npx playwright install chromium` once), then check AUD-007 overflow at 375 px and the AUD-008/009 single announcement in the browser.
2. AUD-002: start the local Supabase stack as in `database-contracts.yml`, then run `npm run db:replay`, `sql/database-contracts.sql` and `node scripts/generate-db-contracts.mjs`. Commit regenerated types if they drift.
3. Any Windows checkout made before `.gitattributes` (including the main checkout): delete `supabase/**/*.sql` and `git checkout -- supabase sql` so SQL is LF, before applying a migration from it.
4. Owner answers D-09 (PO document, RFQ/gate routing, second-person task verification, lead times), then set the lead times on `/production/preparation`.
5. Owner answers D-11 and department heads write and release procedures for the missing areas.
6. Owner answers D-13 (frozen horizon, objective order, oven/finishing/labour capacity).
7. Owner answers D-15 (metal valuation). P6-F1 (`20261215200000`) is fixed and applied to hosted.
8. Owner answers D-17 (recipe approval, OPC UA/MQTT, commissioning).
9. Owner answers D-19 (Phase 8 advisories, concessions, document requirements).
10. Owner answers D-21 (die fitness enforcement, amortization basis) and D-22 (spares on work orders, labour rate). Phase 9 is applied (D-23).
11. Owner answers D-24 (weight tolerance) and D-25 (retail counters, site-scoped counter sales); designate the Om Udyog counter on `/inventory/retail`.
12. Owner answers D-27, D-28 (overhead rate) and D-29 (order/invoice discounts). Phase 11 is applied (D-30).
13. Release owner answers D-32 (apply Phase 12); owner reviews D-31 thresholds on `/insights/intelligence`.
14. Owner answers D-33 (who gets which workspace) and assigns them on `/settings/workspaces`; release owner answers D-34 (apply Phase 13).
15. Owner of D-01: fix `20261213060000_fenestration_site_surveys`, replay the fenestration chain, reconcile with the 9 hosted migrations, then merge; fix P14-A2 in `profile-optimization.ts` with it.
16. Release owner answers D-41 (apply Phase 15); owner answers D-40 (repository visibility, `main` ruleset, artifact retention).
17. Release owner answers D-44 (apply Phase 16); owner answers D-43 (event-delivery cadence). Load multi-year synthetic volume on staging and measure the §50 p95 end to end; fix the home attention list (`ap_home_work`) if it stays the bottleneck.
18. Owner answers D-45 (objectives) and D-47 (Pro plan with point-in-time recovery, off-provider place, key custody, retention); release owner answers D-46 (apply Phase 17). Then run the first hosted backup and a restore drill, record both on `/settings/continuity`, and have a second person confirm the drill.
19. Owner reviews D-48 (KPI definitions, coverage thresholds, owners); release owner answers D-49 (apply Phase 18).
20. Close the seven partial §54 scenarios: one quote-to-cash test, urgent insertion into a frozen schedule, an ageing hardness failure, a split-shift partial pack, a hosted backup drill and a rollback drill (D-47).
21. Phase 20 of the directive (final release, §55–57).

Native run on Windows: `docker run -d --name extrusionos-fs-replay --label codex.fs-replay=true -e POSTGRES_PASSWORD=fs_local_test -e POSTGRES_DB=fs_replay postgres:17`, then
`FS_REPLAY_SQL_TIMEOUT_MS=600000 FS_REPLAY_DOCKER_BIN="C:/Program Files/Docker/Docker/resources/bin/docker.exe" FS_REPLAY_DOCKER_CONTAINER=extrusionos-fs-replay npm run test:postgres`. Recreate the container before each run.

## Owner decisions blocking release

See `14_BUSINESS_POLICY_DECISIONS.md`: D-01 (merge the uncommitted fenestration work in the main checkout), D-02 (apply the ruleset), D-03 (repository visibility), D-04 (apply the AUD-001 migration to hosted), D-06 (read-only hosted comparison for the CRLF defect), D-07 (apply the Phase 2 migrations), D-08 (line-by-line dispatch of finished shared lots), D-09 (Phase 3 policy), D-10 (apply Phase 3 migrations), D-11 (owner-approved procedure for each of the 36 areas), D-12 (apply the Phase 4 migration), D-13 (Phase 5 planning policy), D-14 (apply the Phase 5 migration), D-15 (metal valuation), D-16 (apply the Phase 6 migration), D-17 (Phase 7 policy), D-18 (apply the Phase 7 migration), D-19 (Phase 8 policy), D-20 (apply the Phase 8 migration), D-21/D-22 (Phase 9 policy), D-24/D-25 (Phase 10 policy), D-26 (Phase 10 applied), D-27/D-28/D-29 (Phase 11 policy), D-30 (Phase 11 applied), D-31 (Phase 12 thresholds), D-32 (apply the Phase 12 migration), D-33 (Phase 13 workspaces), D-34 (apply the Phase 13 migration).

## Files changed on this branch

`supabase/migrations/20261213100000_aud001_chemistry_audit_evidence.sql` (new), `tests/fs-foundry-workstream.test.mjs`, `tests/autopilot-batch2-sql.test.mjs`, `components/modules/autopilot-batch7/delay.tsx`, `components/modules/autopilot-batch7/statements.tsx`, `scripts/check-first-load-budget.mjs`, `scripts/verify-fs-postgres.mjs`, `scripts/verify-fs-batch4-postgres.mjs`, `README.md`, `.github/rulesets/main-release-protection.json` (new), `docs/final-development/*` (new).

## Phase 20 status (19 Dec 2026)

Implemented on `feat/phase20-release`, stacked on Phase 19 (PR #33). Not applied to hosted (D-51).
- `20261216500000`: 27 mandatory go-live gates in four tracks, the append-only `acceptance_evidence` register with second-person review and commit-bound engineering results, `public.acceptance_command`, and the three manager roles counted by go-live readiness. Pages `/settings/go-live` and `/settings/go-live/gates/[key]`.
- `20261216600000`: Phase 9 reliability downtime fix (typed minutes default to 0).
- §57 documents complete (`04`, `05`, `10`, `13`, `15` added). Final classification in `15_FINAL_RELEASE_REPORT.md`: development **not complete** (fenestration workstream D-01, 7 partial §54 scenarios, §50 p95 unmeasured); production **not ready**.

## Exact next actions after Phase 20

1. Merge PRs #29 → #33, then the Phase 20 PR, into `main`, in order.
2. Release owner approves and applies, in order: `20261216600000`, `…100000`, `…200000`, `…300000`, `…400000`, `…500000` (`11` §5).
3. Owner sets the Vercel production variables (D-52), starting with `CRON_SECRET` and `APP_URL`.
4. Owner of D-01 fixes `20261213060000_fenestration_site_surveys` and P14-A2, replays the fenestration chain, and merges.
5. Close the seven partial §54 scenarios (item 20 above); measure §50 p95 on staging with multi-year volume.
6. Factory: work through the 21 acceptance gates on `/settings/go-live` (`10_FACTORY_ACCEPTANCE_CHECKLIST.md`).
