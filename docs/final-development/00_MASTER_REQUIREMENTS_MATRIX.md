# 00 — Master requirements matrix

Machine-readable copy: [`requirements-register.json`](requirements-register.json).

Status vocabulary: `verified_complete`, `implemented_unverified`, `partial`, `defective`, `duplicated`, `superseded`, `missing`, `awaiting_external_config`, `awaiting_factory_acceptance`, and `not_reaudited` (not yet checked in this programme; historical claims are not accepted as evidence).

## Phase 1 — stabilisation findings

| ID | Requirement | Authoritative entity / command | Status after this pass | Evidence | Remaining action |
| --- | --- | --- | --- | --- | --- |
| AUD-001 | Each chemistry recording and approval yields exactly one chemistry row and one canonical audit row, including under concurrent submission | `foundry_chemistry_tests`; `record_approved_foundry_chemistry`, `record_foundry_sample`, `review_foundry_sample` | verified locally; `implemented_unverified` on hosted | `20261213100000_aud001_chemistry_audit_evidence.sql`; `tests/fs-foundry-workstream.test.mjs` (fails without the migration, passes with it); native PG17 run: 1 row, 1 audit, backends [1694,1696] | Apply to hosted on authorisation (D-04) |
| AUD-002 | Generated DB types equal the replayed schema | `types/database.ts`, `scripts/generate-db-contracts.mjs` | `not_reaudited` | — | Run `db:replay` + `db:contracts` against local Supabase |
| AUD-003 | Every release gate passes on one commit | `.github/workflows/fs-quality.yml` | `partial` | `08` | Database and browser layers, replay, contracts still to run on this commit |
| AUD-004 | `main` protected by required gates | GitHub ruleset | `awaiting_external_config` | `.github/rulesets/main-release-protection.json` | Owner applies (D-02) |
| AUD-005 | AP-028 die-service edit records `edited` | `ap_proposals.decide` | `verified_complete` (test defect fixed) | `tests/autopilot-batch2-sql.test.mjs` | — |
| AUD-006 | First-load budget measures real build output | `scripts/check-first-load-budget.mjs` | `verified_complete` | production build + `09` | — |
| AUD-007 | No horizontal overflow on phone widths | shared layout | `not_reaudited` | — | Browser sweep at 375 px |
| AUD-008 | One status announcement per delay-notice action | `components/modules/autopilot-batch7/delay.tsx` | `implemented_unverified` | code change | Browser check |
| AUD-009 | One status announcement per statement action | `components/modules/autopilot-batch7/statements.tsx` | `implemented_unverified` | code change | Browser check |
| AUD-010 | Root setup/architecture docs match the system | `README.md`, `docs/ARCHITECTURE.md` | `verified_complete` | both rewritten for the current system | — |

## Phase 2 — architecture and database consolidation

| ID | Requirement | Owner | Status | Evidence | Remaining |
| --- | --- | --- | --- | --- | --- |
| P2-01 | Function/trigger/table ownership register from the catalog | `scripts/generate-db-authority-register.mjs` | `verified_complete` | `03`, CI check | — |
| P2-02 | Append-only, platform-independent migration history | `scripts/check-migration-checksums.mjs`, `.gitattributes` | `verified_complete` | CRLF-vs-LF catalog diff | Re-checkout older Windows copies (`16`) |
| P2-03 | One stock authority for inventory balances | `20261213200000` | `implemented_unverified` (hosted) | PGlite both ways, native contract | D-07 |
| P2-04 | One audit read path | `20261213300000`, `/audit-logs` | `implemented_unverified` (hosted, browser) | schema contract | D-07; browser check |
| P2-05 | Notification/task re-raising across schedule windows | `ap_job_once` | `verified_complete` for notifications | 432 job runs, 0 re-raised | Task path not exercised by seeded data |
| P2-06 | Trigger firing order documented | `trigger-order.md` | `verified_complete` | CI check | — |
| P2-07 | Dispatcher reaches every scheduled job | `sql/fs-schema-contracts.sql` | `verified_complete` | negative check | — |
| P2-08 | Finished shared lots dispatchable | `20261213400000` | `implemented_unverified` (hosted) | native batch 10 | D-07, D-08 |
| P2-09 | Hosted built from LF migrations | hosted DB | `not_reaudited` | — | D-06 (read-only comparison) |
| P2-10 | Batch-named code in domain folders | `02` domain map | `partial` | map done | D-01 |
| P3-01 | Lifecycle with alternate routes (§8) | OLO engine | `verified_complete` | `10` | — |
| P3-02 | 24-row department handoff matrix (§9) | `20261213700000` + existing | `partial` | `10`; handoff tests | D-09 (PO received) |
| P3-03 | Preparation deadlines with re-evaluation (§10) | `20261213600000`, `/production/preparation` | `implemented_unverified` (hosted) | deadline tests | D-09 (lead times), D-10 |
| P3-04 | Verification-based task lifecycle (§11) | task guards | `partial` | `10` | D-09 (second-person verification) |
| P3-05 | Durable events: correlation, causation, version, reconciliation (§12) | `20261213500000` | `implemented_unverified` (hosted) | event backbone tests | D-10 |
| P4-01 | SOP engine capabilities (§13): versioning, roles, qualification, sequential/parallel/conditional steps, measurements and ranges, instrument evidence, photo, document, signature, QR scan, waiting periods, independent verification, maker-checker, repeat inspection, recurring routines, effectiveness review | `20261213800000` + existing SOP migrations | `implemented_unverified` (hosted) | phase 4 SQL + unit tests | D-12 |
| P4-02 | SOP linked to transaction gates: a checklist cannot override a failed physical or financial prerequisite | `guided_sop_command` transaction steps (rechecked at submit and complete) | `verified_complete` | phase 4 SQL test; `tests/guided-sop.test.mjs` | — |
| P4-03 | Coverage of the 36 departmental areas (§13.1) | `sop_coverage_command`, `/tasks/procedures/coverage` | `partial` | coverage test | D-11 (owner-approved procedures per area) |
| P4-04 | Exception requests, authorised deviations, corrective action | existing `exception_requests`, NCR/CAPA | `not_reaudited` | — | — |
| P5-01 | Finite-capacity planning model (§14) | existing planning engine | `partial` | `07` Phase 5 table | gaps: oven, finishing, labour load |
| P5-02 | Bottleneck and capacity forecast (§15) | `20261213900000`, `/production/aps` | `implemented_unverified` (hosted) | phase 5 SQL test | D-14 |
| P5-03 | Schedule freezing and manager-approved rescheduling (§15) | `20261213900000` | `implemented_unverified` (hosted) | phase 5 SQL test | D-13 (fence length), D-14 |
| P5-04 | Scenario simulation (§16) | NOV-024 + `20261213900000` | `partial` | phase 5 SQL test | cost/profit impact not modelled |
| P5-05 | Configurable optimisation objectives (§15) | `ap6_plan_build` | `partial` | — | D-13 |
| P6-01 | Foundry lifecycle and traceability (§17) | FS foundry chain | `partial` | `07` Phase 6 table | P6-F1 fixed (`20261215200000`), applied to hosted |
| P6-02 | Charge-mix recommendation engine (§18) | `20261213950000`, `lib/foundry/charge-advisor.ts` | `implemented_unverified` (hosted) | phase 6 unit + SQL tests | contamination and furnace capacity not modelled; D-16 |
| P6-03 | Actual heat and billet-lot costing with standard and variance (§19) | `20261213950000`, `/foundry/costing` | `implemented_unverified` (hosted) | phase 6 SQL test | D-15, D-16 |
| P6-04 | Mass conservation and controlled discrepancy workflow (§20) | FS metal reconciliation | `not_reaudited` | — | — |
| P7-01 | Complete execution record per production job (§21) | `20261214100000`, `/production/[id]/record` | `implemented_unverified` (hosted) | phase 7 SQL + unit tests | — |
| P7-02 | Controlled recipes with scope, approved limits and deviation analysis (§22) | `20261214100000`, `/production/recipe-control` | `implemented_unverified` (hosted) | phase 7 SQL + unit tests | recipe second approver D-17 |
| P8-01 | Unified material release authority with restrictions and concessions (§24) | `20261215100000`, `/quality/release` | `implemented_unverified` (hosted) | phase 8 SQL + unit tests | advisories not enforced D-19 |
| P8-02 | Forward and reverse genealogy, descendants of a failed result (§25) | `20261215100000`, `/quality/trace`, `/quality/release` | `partial` | phase 8 SQL test | customer-owned metal and replacement material not in the lineage |
| P8-03 | SPC capability gating, Pareto, first-pass yield, engineering documents (§26) | `20261215100000`, `/quality/analytics`, `/quality/engineering-documents` | `implemented_unverified` (hosted) | phase 8 SQL + unit tests | no PFMEA/PPAP content is supplied; D-19 |
| P9-01 | Die engineering passport: approvals, observations, failures, life, cost, fitness and its connections (§27) | `20261215300000`, `/dies/[id]/passport`, `/dies/conditions` | `implemented_unverified` | phase 9 SQL + unit tests | fitness not enforced, cost basis D-21; applied to hosted 14 Dec 2026 (D-23) |
| P9-02 | Maintenance work orders, condition rules, MTBF/MTTR, repeat faults, nitriding intervals (§28) | `20261215300000`, `/maintenance/work-orders`, `/maintenance/reliability` | `implemented_unverified` | phase 9 SQL + unit tests | spares not issued to work orders, labour rate D-22; applied to hosted 14 Dec 2026 (D-23) |
| P10-01 | One inventory authority: 17 stock states, by-site position, commit-time negative-stock guard, integrity scan (§29) | `20261215400000`, `/inventory/authority`, `/inventory/authority/integrity` | `implemented_unverified` | phase 10 SQL + unit tests | report-only scan; applied to hosted 14 Dec 2026 (D-26) |
| P10-02 | Physical bundles: measured vs theoretical kg; existing QR, putaway, pick, counts, split/merge re-audited (§30) | `20261215400000`, `/inventory/authority/bundles` | `implemented_unverified` | phase 10 SQL test | default tolerance D-24 |
| P10-03 | Retail counter (Om Udyog) chain: transfer, receipt, split to pieces, counter sale, invoice, kg and financial reconciliation (§31) | `20261215400000`, `/inventory/retail`, `/inventory/retail/[id]` | `implemented_unverified` | phase 10 SQL + unit tests | site-scoped counter sales D-25; applied to hosted 14 Dec 2026 (D-26) |
| P11-01 | Authority completion: discount, payment, concession and price override enforced; coverage, escalation, policy history (§36) | `20261215500000`, `/settings/authority/coverage` | `implemented_unverified` | phase 11 SQL + unit tests | D-27, D-28; applied to hosted 14 Dec 2026 (D-30) |
| P11-02 | Payment releases: maker-checker, expiry, rejection reason, emergency with later review (§35, §36) | `20261215500000`, `/vendors/payment-releases` | `implemented_unverified` | phase 11 SQL test | D-27; applied to hosted 14 Dec 2026 (D-30) |
| P11-03 | Metal exposure register per order: acceptance, advance, reservation and price protection kept apart (§33) | `20261215500000`, `/insights/metal-exposure/register` | `implemented_unverified` | phase 11 SQL + unit tests | advance definition D-29; applied to hosted 14 Dec 2026 (D-30) |
| P11-04 | Profit by 12 dimensions: contribution, gross, net; estimated and unevidenced jobs kept out of profit (§34) | `20261215500000`, `/insights/costing/profit/by` | `implemented_unverified` | phase 11 SQL test | overhead rate D-28; applied to hosted 14 Dec 2026 (D-30) |
| P12-01 | One operational intelligence framework: 15 domains over existing jobs, proposals and exceptions, with job freshness (§37) | `20261215600000`, `/insights/intelligence` | `implemented_unverified` | phase 12 SQL + unit tests | not applied (D-32) |
| P12-02 | 18 deterministic recommendations, each with the ten required fields; money kinds for finance roles only (§38) | `20261215600000`, `/insights/intelligence/recommendations` | `implemented_unverified` | phase 12 SQL + unit tests | thresholds D-31; not applied (D-32) |
| P12-03 | AI governance: provider configuration, audit history, human review, protected decisions with their controls (§39) | `20261215600000`, `/ai/governance` | `implemented_unverified` | phase 12 SQL + unit tests | not applied (D-32) |
| P13-01 | Six-question attention read with next action for every workspace; home page opens with it (§40) | `20261215700000`, `/workspace/[key]`, `/dashboard` | `implemented_unverified` | phase 13 SQL + unit tests | not applied (D-34) |
| P13-02 | 22 role workspaces over the 15 roles; owner/admin assignment, audited, no added permission (§41) | `20261215700000`, `/workspace`, `/settings/workspaces` | `implemented_unverified` | phase 13 SQL + unit tests | policy D-33; not applied (D-34) |
| P13-03 | Control tower: 19 drillable metrics with measured / zero / not recorded / unavailable / restricted states (§42) | `20261215700000`, `/insights/control-tower` | `implemented_unverified` | phase 13 SQL + unit tests | not applied (D-34) |
| P13-04 | Shop floor: shift handover from every station, bilingual (§43); tables overflow-safe and guarded by a test (§44) | `floor-app.tsx`, four table fixes | `implemented_unverified` | phase 13 unit test | browser sweep pending (AUD-007) |
| P14-01 | Configurator manufacturing output checked against controlled profile, drawing, hardware, glass, quotation, customer and order records (§45) | `20261215800000`, `/systems-configurator/integrity` | `implemented_unverified` | phase 14 SQL + unit tests | tolerance D-35; apply D-36 |
| P14-02 | Per-configuration map of the 16 §45 integrations (linked / gap / not recorded / not in this release) | `20261215800000`, `/systems-configurator/projects/[id]/integration` | `implemented_unverified` | phase 14 SQL tests | apply D-36 |
| P14-03 | Technical audit: optimization conservation, DXF section geometry, constraints, outputs, no fabricated certification (§45) | `04_CONFIGURATOR_ENGINEERING_AUDIT.md` | `verified_complete` | phase 14 unit tests | P14-A2 recorded for D-01 |
| P14-04 | Parametric configuration, revision control, glass calculations, cutting optimization, manufacturing documentation | committed configurator | `implemented_unverified` | existing configurator tests | extended by D-01 |
| P14-05 | 2D dimensioned drawings, 3D, cross-sections, hardware placement, DXF export, installation documentation | fenestration workstream (uncommitted) | `partial` | D-01 reports "local and unverified" | owner of D-01 |
| P14-06 | Hardware procurement, hardware/glass stock reservation, warranty and replacement for installed units | fenestration workstream (uncommitted) | `missing` | — | owner of D-01 |
| P15-01 | Database security posture verified and enforced: RLS, grants, security-definer search paths, signed-out functions, policies, views, audit append-only (§46) | `20261216100000`, `/settings/security/verification`, PG17 contract | `implemented_unverified` | phase 15 SQL test | release owner (D-41) |
| P15-02 | Signed-out role holds no table, view or sequence privilege, now and by default (§46) | `20261216100000` | `implemented_unverified` | phase 15 SQL test | release owner (D-38, D-41) |
| P15-03 | Application boundaries: every API route authorizes on the server; service-role key server-only; CSP, same-origin, headers; constant-time signatures (§46) | `tests/phase15-security-unit.test.mjs`, `06_SECURITY_AND_ACCESS_MATRIX.md` | `verified_complete` | phase 15 unit test | — |
| P15-04 | Repository security: visibility, secret scan of tree and history, artifact inventory, rotation and retention recommendations (§47) | `05_REPOSITORY_SECURITY_REPORT.md`, `scripts/security/scan-repository.mjs` | `implemented_unverified` | scanner unit test; scan run 15 Dec | owner (D-40: visibility, ruleset, retention) |
| P15-05 | Consequential records traceable: append-only or before/after history with actor, role, time; corrections are new records (§48) | `20261216100000`, `/settings/security/audit-coverage` | `implemented_unverified` | phase 15 SQL test | release owner (D-39, D-41) |
| P16-01 | Row-level policies evaluate session helpers once per statement; business foreign keys indexed; regressions fail the contract (§49) | `20261216200000`, `private.p16_performance_checks` | `implemented_unverified` | phase 16 SQL test; benchmark 2,024 → 9 ms | release owner (D-44) |
| P16-02 | Unnecessary polling removed: data polls pause in hidden tabs and catch up on return (§49) | `lib/hooks/visible-interval.ts` | `verified_complete` | phase 16 unit test | — |
| P16-03 | Performance objectives measured and documented with bottleneck and remediation; no invented benchmarks (§50) | `09_PERFORMANCE_BENCHMARKS.md` | `partial` | hosted pg_stat_statements; local benchmark | staging with multi-year volume for end-to-end p95 |
| P16-04 | Actionable health view: database, jobs, events, delivery, integrations, devices, reconciliation, errors, failed transactions, RPC latency, incidents (§51) | `20261216200000`, `/settings/system-health`, `/settings/system-health/latency` | `implemented_unverified` | phase 16 SQL test | release owner (D-44) |
| P16-05 | Operational incident register with containment and resolution, audit-traced (§51) | `20261216200000`, `/settings/system-health/incidents` | `implemented_unverified` | phase 16 SQL test | release owner (D-44) |
| P16-06 | Structured server logs with deployment identity and redaction (§51) | `lib/observability/log.ts` | `verified_complete` | phase 16 unit test | — |
| P7-03 | Edge devices: kinds, simulated/commissioned, health, buffering, CSV and Modbus adapters (§23) | `20261214100000`, `scripts/edge/` | `implemented_unverified` (hosted) | phase 7 SQL + unit tests | OPC UA, MQTT and site commissioning D-17 |

## Domain requirements (Phases 2–20)

Every domain below is `not_reaudited`. The parallel domain audit could not run (usage limit). Rows are listed so the matrix is complete in scope, not to claim status.

| Domain | Directive sections | Status |
| --- | --- | --- |
| Identity, access, security, portals, AI governance | §39, §46–48 | §39 re-audited in Phase 12 (P12-03); §46–48 in Phase 15 (P15-01..05) |
| CRM, sales, commercial, metal exposure, approval authority | §32, §33, §36 | re-audited in Phase 11 (P11-01..03) |
| Orchestration, events, tasks, Autopilot, SOP engine | §8–13, §37–38 | §8–13 in Phases 3–4; §37–38 re-audited in Phase 12 (P12-01, P12-02) |
| Planning/APS, dies, maintenance | §14–16, §27–28 | `not_reaudited` |
| Foundry, billets, metal reconciliation, foundry costing | §17–20 | `not_reaudited` (AUD-001 fixed) |
| MES, shop floor, recipes, equipment integration | §21–23, §43 | `not_reaudited` |
| Quality, material release authority, traceability, QMS | §24–26 | `not_reaudited` |
| Inventory, warehouse, QR bundles, dispatch, dealer/retail | §29–31 | re-audited in Phase 10 (P10-01..03) |
| Finance, procurement, costing, profitability, KPIs | §34–35, §53 | §34–35 re-audited in Phase 11 (P11-02, P11-04); §53 in Phase 18 (P18-01..05) |
| UX consolidation, control tower, configurator, performance, observability, DR | §40–45, §49–52 | §40–44 re-audited in Phase 13 (P13-01..04); §45 in Phase 14 (P14-01..06); §49–51 in Phase 16 (P16-01..06); §52 in Phase 17 (P17-01..06) |
| Integration and adversarial testing | §54 | Phase 19 (P19-01..04): 43 of 50 scenarios verified, 7 partial, listed in `08_TEST_AND_REGRESSION_REGISTER.md` |

## Phase 20 — factory acceptance and production release

| ID | Requirement | Owner | Status | Evidence | Remaining |
| --- | --- | --- | --- | --- | --- |
| P20-01 | §55 mandatory gates, not an average; software release and factory acceptance kept apart | `acceptance_command`, `private.p20_gates()` | `implemented_unverified` (hosted) | `20261216500000`; `tests/phase20-acceptance-sql.test.mjs`, `tests/phase20-acceptance-unit.test.mjs` | D-51 |
| P20-02 | No fabricated sign-off: second-person review, append-only, commit-bound engineering results | `public.acceptance_evidence` | `implemented_unverified` (hosted) | same | D-50 (b) |
| P20-03 | The 21 manufacturing, finance and factory acceptance gates | owner and departments | `awaiting_factory_acceptance` | `10_FACTORY_ACCEPTANCE_CHECKLIST.md` | factory work |
| P20-04 | §56 definition of done assessed | release report | `verified_complete` | `15_FINAL_RELEASE_REPORT.md` §12 | — |
| P20-05 | §57 documentation set | `docs/final-development/` | `verified_complete` | unit test checks all 17 files exist | — |
| P20-06 | Phase 9 downtime defect | `private.p9_reliability` | `implemented_unverified` (hosted) | `20261216600000`; `tests/phase9-die-sql.test.mjs` | D-51 |
