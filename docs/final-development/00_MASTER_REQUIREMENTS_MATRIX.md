# 00 — Master requirements matrix

Machine-readable copy: [`requirements-register.json`](requirements-register.json).

Status vocabulary: `verified_complete`, `implemented_unverified`, `partial`, `defective`, `duplicated`, `superseded`, `missing`, `awaiting_external_config`, `awaiting_factory_acceptance`, and `not_reaudited` (not yet checked in this programme; historical claims are not accepted as evidence).

## Phase 1 — stabilisation findings

| ID | Requirement | Authoritative entity / command | Status after this pass | Evidence | Remaining action |
| --- | --- | --- | --- | --- | --- |
| AUD-001 | Each chemistry recording and approval yields exactly one chemistry row and one canonical audit row, including under concurrent submission | `foundry_chemistry_tests`; `record_approved_foundry_chemistry`, `record_foundry_sample`, `review_foundry_sample` | see `07` | `implemented_unverified` (hosted) — verified locally | `20261213100000_aud001_chemistry_audit_evidence.sql`; `tests/fs-foundry-workstream.test.mjs` (fails without the migration, passes with it); native PG17 run: 1 row, 1 audit, backends [1694,1696] | Apply to hosted on authorisation (D-04) |
| AUD-002 | Generated DB types equal the replayed schema | `types/database.ts`, `scripts/generate-db-contracts.mjs` | `not_reaudited` | — | Run `db:replay` + `db:contracts` against local Supabase |
| AUD-003 | Every release gate passes on one commit | `.github/workflows/fs-quality.yml` | `partial` | `08` | Database and browser layers, replay, contracts still to run on this commit |
| AUD-004 | `main` protected by required gates | GitHub ruleset | `awaiting_external_config` | `.github/rulesets/main-release-protection.json` | Owner applies (D-02) |
| AUD-005 | AP-028 die-service edit records `edited` | `ap_proposals.decide` | `verified_complete` (test defect fixed) | `tests/autopilot-batch2-sql.test.mjs` | — |
| AUD-006 | First-load budget measures real build output | `scripts/check-first-load-budget.mjs` | `verified_complete` | production build + `09` | — |
| AUD-007 | No horizontal overflow on phone widths | shared layout | `not_reaudited` | — | Browser sweep at 375 px |
| AUD-008 | One status announcement per delay-notice action | `components/modules/autopilot-batch7/delay.tsx` | `implemented_unverified` | code change | Browser check |
| AUD-009 | One status announcement per statement action | `components/modules/autopilot-batch7/statements.tsx` | `implemented_unverified` | code change | Browser check |
| AUD-010 | Root setup/architecture docs match the system | `README.md` | `verified_complete` for README; `docs/ARCHITECTURE.md` still describes the V1 folder plan | — | Rewrite `docs/ARCHITECTURE.md` with the domain map (Phase 2) |

## Domain requirements (Phases 2–20)

Every domain below is `not_reaudited`. The parallel domain audit could not run (usage limit). Rows are listed so the matrix is complete in scope, not to claim status.

| Domain | Directive sections | Status |
| --- | --- | --- |
| Identity, access, security, portals, AI governance | §39, §46–48 | `not_reaudited` |
| CRM, sales, commercial, metal exposure, approval authority | §32, §33, §36 | `not_reaudited` |
| Orchestration, events, tasks, Autopilot, SOP engine | §8–13, §37–38 | `not_reaudited` |
| Planning/APS, dies, maintenance | §14–16, §27–28 | `not_reaudited` |
| Foundry, billets, metal reconciliation, foundry costing | §17–20 | `not_reaudited` (AUD-001 fixed) |
| MES, shop floor, recipes, equipment integration | §21–23, §43 | `not_reaudited` |
| Quality, material release authority, traceability, QMS | §24–26 | `not_reaudited` |
| Inventory, warehouse, QR bundles, dispatch, dealer/retail | §29–31 | `not_reaudited` |
| Finance, procurement, costing, profitability, KPIs | §34–35, §53 | `not_reaudited` |
| UX consolidation, control tower, configurator, performance, observability, DR | §40–45, §49–52 | `not_reaudited` |
