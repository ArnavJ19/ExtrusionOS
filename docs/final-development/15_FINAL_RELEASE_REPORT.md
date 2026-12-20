# 15 — Final development and release report (§56, §59)

**As of:** 19 Dec 2026 (IST). Branch `feat/phase20-release`, stacked on PRs #29–#33 (Phases 15–19). Hosted Supabase was read the same day.

**Classification**
- **Development completion: not complete.** Open software blockers are listed in §11. The consolidation programme (Phases 1–20) is built and tested. The fenestration and advanced configurator workstream is not merged (D-01): it carries a known defect and a migration that fails on every chain.
- **Production readiness: not ready.** Hosted lacks six programme migrations. None of the 21 factory-acceptance gates can pass yet, because the factory has no master data, accounts, drills, integrations or parallel run on the system. These are not software defects (§12).

Every claim below names its evidence. No staff sign-off, equipment commissioning, accounting reconciliation or live integration result was created or assumed.

## 1. Initial condition (13 Dec 2026, `f8c39312`)

Source: `01_CURRENT_STATE_AUDIT.md`.
- **Repository:** 516 migrations, 481 test files and 563 pages. The repository was public and `main` had no branch protection.
- **Reproduced defects:**
  - AUD-001: chemistry recorded with no audit row, on every chemistry path.
  - AUD-005: a test that failed on some calendar days.
  - AUD-006: a brittle first-load budget script.
  - AUD-008 and AUD-009: duplicate status announcements.
  - AUD-010: obsolete README.
- **Native PostgreSQL gate:** failing.
- **Main checkout:** 225 uncommitted fenestration and configurator changes owned by another workstream.
- **Phase 0 domain audit:** not run, because the account's usage limit was reached. Earlier batch reports were treated as unverified claims.

## 2. Final condition

- **Migrations:** 543. The programme added 28, from 13 to 16 Dec 2026. 22 of them are applied to hosted (through `20261215900000`). Not applied: Phases 15, 16, 17, 18 and 20 (`20261216100000`–`20261216600000`).
- **Size:** 608 pages and 521 test files. 58 commits since `f8c39312`: 299 files changed, +38,631 / −964 lines.
- **Hosted data:** 1 company, 2 staff accounts and 0 orders. The database holds no transactional record, so physical and financial reconciliation cannot yet be shown on hosted data.
- **CI:** PRs #29–#33 have all ten required checks green: application, dependency audit, PostgreSQL 17 replay and concurrency, unit, database, browser, release gate, database contracts and both Vercel checks.

## 3. Implementation summary by phase

Detail and evidence: `07_IMPLEMENTATION_PROGRESS.md`.

| Phase | Scope (§) | Migration | Hosted |
| --- | --- | --- | --- |
| 1 Stabilisation | AUD-001…010 | `20261213100000` | applied |
| 2 Consolidation | ledger at commit, one audit read path, LF-only history | `…200000`, `…300000`, `…400000` | applied |
| 3 Orchestration | §8–12: preparation deadlines, 3 handoffs, event version, correlation and causation | `…500000`–`…700000` | applied |
| 4 SOP engine | §13: evidence kinds, waits, branches, qualification, 36-area coverage | `…800000` | applied |
| 5 APS | §14–17: frozen schedule, capacity forecast, scenarios | `…900000`, `20261214200000` | applied |
| 6 Foundry | §18–21: heat costing, charge advisor; P6-F1 price columns | `…950000`, `20261215200000` | applied |
| 7 MES | §22–24: recipe limits, device mode and health, edge spooling, Modbus read | `20261214100000` | applied |
| 8 Quality | §25–27: release decision, restrictions, concessions, genealogy, SPC gating | `20261215100000`, `…000000` | applied |
| 9 Die and maintenance | §28: passport, approvals, failures, work orders, reliability | `20261215300000` (+ fix `20261216600000`) | applied (fix not applied) |
| 10 Inventory | §29–31: 17-state register, integrity scan, commit-time negative-stock guard, retail counter | `20261215400000` | applied |
| 11 Commercial | §32–36: four authority types enforced, payment releases, metal register, profit by 12 dimensions | `20261215500000` | applied |
| 12 Intelligence | §37–39: 15-domain framework, 18 detectors, AI governance | `20261215600000` | applied |
| 13 UX | §40–44: 22 workspaces, attention read, control tower | `20261215700000` | applied |
| 14 Configurator | §45: integrity check and integration map | `20261215800000`, `…900000` | applied |
| 15 Security | §46–48: anon revoke, 10 security checks, audit catalogue (47 history, 2 append-only) | `20261216100000` | **not applied** (D-41) |
| 16 Performance | §49–51: RLS init-plan rewrite, 395 FK indexes, 21 health signals, incidents | `20261216200000` | **not applied** (D-44) |
| 17 Continuity | §52: backup and drill registers, encrypted backup and restore scripts | `20261216300000` | **not applied** (D-46) |
| 18 KPIs | §53: 88-KPI dictionary, corrected shared KPIs, OEE gated at 95 % coverage | `20261216400000` | **not applied** (D-49) |
| 19 Validation | §54: native race tests, properties, 17 invariants, scenarios | none | — |
| 20 Release | §55–57: 27 mandatory gates, second-person evidence, final documents | `20261216500000` | **not applied** (D-51) |

### Phase 20 in detail

- **Gates and verdicts:**
  - `private.p20_gates()` defines 27 gates in four tracks: engineering 6, manufacturing 7, finance 6, factory 8.
  - No average is taken. *Software release* (engineering) and *factory acceptance* (the other three tracks) are reported apart. Production release needs both.
- **Measured gates** read the live records:
  - security checks;
  - critical integrity findings and incidents;
  - functions the build calls;
  - masters, die press approvals and alloy specifications;
  - cutover sign-off;
  - approved pricing rules and payment authority rules;
  - device mode and calibration;
  - confirmed outage and restore drills;
  - accounts and walkthroughs for the required roles.
- **Recorded gates** use `public.acceptance_evidence`, an append-only, audited register:
  - one owner or administrator records the result and a different one confirms or disputes it;
  - a retry with the same request id records once, and a stale write is refused;
  - references that carry credentials are refused;
  - "not applicable" is accepted on four gates only.
  - Engineering results name the 40-character commit and count only for the build reporting it (`VERCEL_GIT_COMMIT_SHA`, supplied by the server, never the browser).
- **Pages:**
  - `/settings/go-live` shows the gates and the separate verdicts, with the earlier setup checklist kept underneath as supporting detail;
  - `/settings/go-live/gates/[key]` shows one gate: what it measures, what the evidence must show, the latest result with its review, and the history, 10 a page.
- **Go-live roles:** `private.go_live_roles()` now counts the sales manager, dispatch manager and factory manager roles added on 7 Dec. Before this change their accounts and walkthroughs were invisible to go-live readiness.
- **Pilot checks moved:** the six old checks (GST, Tally, weighbridge, staging, parallel run, backup) were removed from the setup checklist because they are now gates with second-person review. Their earlier rows still parse.

## 4. Defects resolved in the programme

| Defect | Fix | Evidence |
| --- | --- | --- |
| AUD-001: chemistry without audit evidence | `20261213100000` | PGlite + native PG17: 1 row, 1 audit under concurrency |
| CRLF checkout silently skipped a text patch (`link_billets_to_production_job`) | `.gitattributes` LF; `db:checksums` refuses CRLF | Phase 2 |
| Shared finished lots blocked from packing | `20261213400000` | native batch 10 |
| SPC chart function on hosted had a CRLF body | `20261215000000` | D-06 |
| P6-F1: foundry roles could read metal purchase rates | `20261215200000` | applied |
| Negative-stock guard checked per custody, not per account | Phase 10 guard | `tests/phase10-*` |
| Advance and discount second-step role checks | Phase 11 review fixes | PR #25 |
| Shipped kg counted returned and damaged shipments; receivables counted credits | `20261216400000` | `tests/phase18-kpi-sql` |
| A positive requirement could plan zero billets (`ceilQuantity`) | Phase 19 | property test counterexample kept |
| **Phase 9 downtime: `downtime_minutes` (default 0) took precedence over recorded start and end, so untyped breakdowns counted no downtime and MTBF was overstated** | `20261216600000` (this phase) | `tests/phase9-die-sql.test.mjs` new case: 3 h recorded, 0 typed → 3 h |
| Review findings on PRs #25–#33 (Codex and CI) | per-PR fix commits | `07` |

## 5. Architecture, database, workflow and SOP improvements

| Area | Before | After | Register |
| --- | --- | --- | --- |
| Duplicated authority | Stock balance, audit read and KPI paths had more than one writer or reader | One stock authority checked at commit; one audit trail view; one KPI dictionary mirrored in SQL | `02`, `03`, `17` |
| Database integrity | Balance could drift from the ledger; outflows could go negative | Both refused at commit; 17 cross-domain invariants checked | `03`, `sql/phase19-invariants.sql` |
| Workflows | 21 of 24 handoffs; no preparation deadlines; events without correlation | 23 of 24 raised; PO received is a gap (D-09); deadlines; versioned and correlated events with re-emission | `04`, `10_DEPARTMENT_HANDOFF_MATRIX.md` |
| SOP enforcement | Sequential steps and ranges only | Instrument, photo, document, signature and QR evidence; waits; branches; qualification; coverage of 36 areas | `05` |
| Manufacturing | — | APS, heat costing, MES device control, quality release, die passport and reliability, inventory authority | `07` |
| Financial controls | Authority rules recorded, not enforced | Discount, price floor, payment and concession enforced once a rule exists; payment releases with maker-checker | `07` Phase 11 |
| Security | Anon had table privileges by default; 47 consequential tables had no history | Revoked now and by default; 10 checks; history or append-only on every consequential table | `05_REPOSITORY_SECURITY_REPORT.md`, `06` |
| Go-live | Average percentage over mixed checks | 27 mandatory gates, two verdicts, second-person evidence | `10_FACTORY_ACCEPTANCE_CHECKLIST.md` |

## 6. Performance benchmarks

Source: `09_PERFORMANCE_BENCHMARKS.md`. Only measured values are given.
- **Hosted server-side means:**
  - operational page RPC 77 ms (max 132);
  - dashboard snapshot 215 ms (max 1,022);
  - home attention list 756 ms (max 1,530): the bottleneck.
- **RLS init-plan rewrite** (local, 50k rows): 2,024 → 9 ms.
- **First-load budget:** all 6 measured routes within budget.
- **Not measured:** no §50 p95 end to end. `pg_stat_statements` has no percentiles, and no multi-year load test has been run. This is open.

## 7. Test, native PostgreSQL, build and migration results

See §13 for this branch's runs. CI on PR #33 (Phase 19 head): every required job green, including PostgreSQL 17 replay and concurrency and database contracts. Phase 19 matrix: 43 of 50 §54 scenarios verified and 7 partial, with the gaps named in `08`.

## 8. Known limitations and external dependencies

Detail: `13_EXTERNAL_CONFIGURATION_REGISTER.md`.
- **Supabase Free plan:** no provider backup and no PITR. The proposed 15-minute RPO is not reachable (D-47).
- **Vercel production** has only the three Supabase variables:
  - no `CRON_SECRET`, so both cron routes refuse every call;
  - no `APP_URL`;
  - no email, WhatsApp, push, GST provider or payment-link configuration (D-52).
- **Not configured:**
  - no GST e-invoice / e-way bill provider;
  - no Tally round-trip with Omalco's company;
  - no device registered or commissioned;
  - no OPC UA or MQTT client (D-17).
- **No hosted backup or drill** has been run (D-47).
- **Repository:** public, with no `main` ruleset and Dependabot off (D-02, D-03, D-40).
- **Not measurable:** working capital (stock is not valued at cost) and cash-flow forecast accuracy beyond receipts (P18-05).

## 9. Factory acceptance requirements

All 21 manufacturing, finance and factory gates in `10_FACTORY_ACCEPTANCE_CHECKLIST.md` are open. Each needs physical or organisational work that software cannot do:
- approved masters;
- opening stock count and balances;
- a pricing policy;
- department accounts;
- walkthroughs and training;
- commissioning;
- QR and offline trials;
- a hold-and-recall drill;
- the parallel run;
- a confirmed restore drill.

## 10. Deployment sequence and rollback

Detail: `11_MIGRATION_AND_DEPLOYMENT_PLAN.md`.
1. **Merge:** merge PRs #29 → #33, then this Phase 20 PR, into `main` in order. CI must be green on the merge commit.
2. **Prepare hosted:**
   - take an encrypted database backup with `scripts/dr/backup-database.mjs` and record it;
   - re-checkout the SQL as LF.
3. **Apply to hosted, in order and each on its own approval:**
   - `20261216600000` (independent, D-51);
   - `20261216100000` (D-41);
   - `20261216200000` (D-44, quiet window);
   - `20261216300000` (D-46);
   - `20261216400000` (D-49);
   - `20261216500000` (D-51).
4. **Configure:** set the Vercel variables (D-52).
5. **Deploy and check:**
   - deploy `main`;
   - check `/settings/about`;
   - check that `/settings/continuity` shows no missing function;
   - check `/settings/go-live`.
6. **Record the engineering gate results** for the deployed commit, and have a second person confirm them.

**Rollback:**
- application: promote the previous Vercel deployment;
- failed migration: nothing to undo, because the file ran in one transaction;
- wrong migration: write a forward corrective migration, never a drop;
- data loss: restore from the encrypted backup (`12_DISASTER_RECOVERY_RUNBOOK.md`).

A rollback drill has not been run (§54 scenario 50, partial).

## 11. Remaining items, classified (§59)

| Item | Class |
| --- | --- |
| Fenestration and advanced configurator workstream (89 uncommitted migrations in the main checkout, 9 on hosted): `20261213060000_fenestration_site_surveys` fails on every chain (enum vs text `system_type`); P14-A2 kerf counted twice in `profile-optimization.ts` | **Software development blocker** (owner: fenestration workstream, D-01) |
| 7 partial §54 scenarios: one quote-to-cash test, urgent insertion into a frozen schedule, ageing hardness failure, split-shift partial pack, hosted backup drill, rollback drill (and the end-to-end §50 p95) | **Software development blocker** (verification gap; the last two also need D-47) |
| Home attention list (`ap_home_work`, mean 756 ms) is the dashboard bottleneck | Software development blocker (performance, until measured against §50 under load) |
| Apply Phases 15–18 and 20 to hosted | Business-policy decision (D-41, D-44, D-46, D-49, D-51) |
| Vercel variables, GST provider, WhatsApp, email | External integration dependency (D-52) |
| Supabase plan, backups, key custody | External integration dependency / business-policy decision (D-47) |
| Repository visibility, ruleset, Dependabot | Business-policy decision (D-02, D-03, D-40) |
| Procedure content for 36 SOP areas | Business-policy decision (D-11) |
| Planning, valuation, recipe, quality, die, inventory, commercial, KPI and workspace policies | Business-policy decisions (D-09, D-13, D-15, D-17, D-19, D-21, D-22, D-24, D-25, D-27–D-29, D-31, D-33, D-35, D-43, D-45, D-48, D-50) |
| Device commissioning, calibration and weighbridge trial | Physical factory commissioning requirement |
| The 21 manufacturing, finance and factory gates | Factory acceptance requirement |
| OPC UA / MQTT, PO as a received document, second-person verification of ordinary tasks, shift clock-window SOP steps | Approved future enhancement (once decided: D-17, D-09) |

## 12. Definition of done (§56)

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | In-scope requirements implemented or superseded | **Not met** | `requirements-register.json`: partial and missing items, fenestration (D-01) |
| 2 | Critical and high defects resolved | **Not met** | Known: P14-A2 and the failing fenestration migration (both in the unmerged workstream). None open on this branch. |
| 3 | No disguised placeholders | Met on this branch | Pages that need an unapplied migration say so; measured-only and missing states are explicit (P13, P18, P20) |
| 4 | Commands connected to database operations | Met | every phase's `*_command` and its SQL tests |
| 5 | Critical operations transactional | Met | ledger, allocation and payment guards; native race tests (P19) |
| 6 | SOP enforcement not bypassable | Met for implemented gates | `05` §3 |
| 7 | Departmental workflows integrated | Met except PO received (D-09) | `04`, `10_DEPARTMENT_HANDOFF_MATRIX.md` |
| 8 | Physical and financial records reconcile | **Not demonstrable** | Invariants hold, but hosted has no transactional rows |
| 9 | Role restrictions at authoritative boundaries | Met | RLS, command role checks, P15 checks |
| 10 | Automated tests pass | Met | §13 |
| 11 | Native database verification passes | Met in CI (PR #33) | PostgreSQL 17 job |
| 12 | Production build succeeds | Met | §13 |
| 13 | Contracts match the migration chain | Met in CI up to Phase 19; Phase 20 types regenerated | database-contracts job; §13 |
| 14 | Performance evidence recorded | Partial | `09`: server side measured, p95 not |
| 15 | Security evidence recorded | Met | `05_REPOSITORY_SECURITY_REPORT.md`, `06` |
| 16 | Deployment and recovery documented | Met | `11`, `12` |
| 17 | External dependencies identified | Met | `13` |
| 18 | No unsupported completion claims | Met | this report |

## 13. Commands run for this report (19 Dec 2026, Windows 11, Node 22)

Full table: `08_TEST_AND_REGRESSION_REGISTER.md`, Phase 20. The PR #34 head was merged to `main` as `d7859add` on 20 Dec 2026.

| Command | Result |
| --- | --- |
| `npm run lint`, `npm run typecheck` | pass |
| `npm run test:unit` | 1,528 / 1,528 (CI) |
| `npm run test:database` | 2,304 / 2,304 (local and CI) |
| `npm run test:postgres` (PostgreSQL 17) | pass (CI) |
| `npm run build` + first-load budget | pass (CI) |
| `npm run test:browser` | pass (CI) |
| `npm run db:checksums` | 543 migrations match |
| `npm run db:replay` + `sql/database-contracts.sql` + type generation | pass; generated types match the chain (local PostgreSQL 18.3 and CI) |
| `npm run db:authority -- --check` | current |
| `npm test` | not run as one command; it runs the unit, database and browser layers above |
