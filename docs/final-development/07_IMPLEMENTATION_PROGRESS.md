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

## Phase 3 — Unified operational orchestration (13 Dec 2026)

| Item | Result | Evidence |
| --- | --- | --- |
| §8 lifecycle with alternate routes | Verified: OLO creates tasks only for the route an order takes (QC route, ageing, finishing, mill finish, outsourced billets) | `docs/ORDER_LIFECYCLE_ORCHESTRATION.md`; `10` |
| §9 department matrix | 21 of 24 rows already served; 3 added (new RFQ, value addition, loading completed); PO received is a gap (D-09) | `20261213700000`; `10`; `tests/phase3-department-handoffs-sql.test.mjs` |
| §10 preparation deadlines | Deadline = planned start − preparation duration − risk buffer, for billets (allocate / cast + homogenise / purchase) and the die (correction + preheat soak from the approved standard). Re-evaluated from the live schedule on every read and hourly; alerts resolve when on time. Rank-5 billet and rank-3 die triggers unchanged. Durations start unset and show "Lead time not set" | `20261213600000`; `/production/preparation`; `tests/phase3-preparation-deadlines-sql.test.mjs` |
| §11 task lifecycle | Verified present (table in `10`); second-person verification of ordinary tasks needs a decision (D-09) | `10` |
| §12 durable events | Added event version, correlation and causation; failed emits are re-emitted by the scheduled scan with the same dedupe key. Already present and kept: outbox, dedupe, delivery history, backoff retry, dead letter after 5 attempts, audited manual retry, scheduled-job health | `20261213500000`; `tests/phase3-event-backbone-sql.test.mjs` |
| Critical effects | Stock, holds, financial posting and authorisation stay transactional; alert and event failures are recorded and never block or release anything | triggers catch into `domain_event_emit_errors` / `olo_engine_errors` |
| Not in scope of this phase | Phase 4 SOP engine | directive Phase 4 |

## Phase 4 — Enterprise SOP enforcement engine (13 Dec 2026)

| §13 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| Version-controlled procedures, maker-checker release | Present (`procedure_versions`, plan released by a different reviewer) | Kept | `20261022390000`, `20261028010000` |
| Department / role assignment | Owner, backup, verification roles present | Each procedure can be tagged with one of the 36 §13.1 areas | `operating_procedures.department_area` |
| Employee qualification | Only for QC release and production start | A plan can require a competency; the performer needs independent standing (same rule as the existing gates: not expired, not revoked, not outdated by a procedure revision) at start and at completion | `private.sop_require_qualification` |
| Mandatory sequential steps | Present | Kept as the default | |
| Parallel prerequisites | Missing | Neighbouring steps in the same group may be recorded in any order; the next step waits for the whole group | `allowed_steps` in the run view |
| Conditional branches | Missing | A step can apply only when an earlier measurement is above or below a value; otherwise it is shown as not applicable | `when` |
| Numeric measurements, approved ranges | Present (out of range → independent rework review) | Kept | |
| Instrument-generated evidence | Missing | A measurement can require an active instrument whose latest check passed and is still valid, with the reading inside the instrument's range | `measuring_instruments`, `instrument_checks` |
| Photographs, documents | Missing | Stored in this run's storage folder and checked to exist before the step is accepted | `floor-media/…/sop_step/<run>/`, `documents/…/sop-evidence/<run>/` |
| Signatures | Missing | The performer types their registered full name | |
| QR scanning | Missing | Scanned ExtrusionOS labels (EO/EO2) or typed codes, matched to a die, billet, bundle, machine or active instrument of the company | |
| Time-based restrictions, mandatory waiting | Missing | A step can require 1 minute to 7 days after the previous step's evidence; refused earlier. Clock-window restrictions (e.g. only on a given shift) are not added | `wait_minutes` |
| Independent verification, repeat inspection | Present | Kept | |
| Recurring procedures, effectiveness review | Present (opening/closing routines; procedure improvements with measured outcome) | Kept | |
| Exception requests, authorised deviations, corrective action | Present elsewhere (`exception_requests`, NCR/CAPA); not re-audited in this phase | — | |
| Linked to business commands and DB gates | Transaction steps are rechecked at submit and completion | Unchanged and tested: a released checklist cannot complete while the linked record is outside its accepted states | phase 4 SQL test |
| §13.1 coverage of 36 areas | No register | `/tasks/procedures/coverage` shows each area as covered, instructions only, draft or missing. **No operating parameters were invented**: an area without an approved Omalco procedure stays "missing" until its business owner writes and approves one (D-11) | `sop_coverage_command` |

## Phase 5 — Advanced planning and scheduling (13 Dec 2026)

| §14–16 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| Configurable resources (any press tonnage, not hard-coded to two presses) | Present: `machines` with type and tonnage; ageing ovens, finishing lines, cutting and packing are machine types | Kept | `machines` |
| Resource calendars, shift schedules, machine capacity | Present: factory calendar, per-machine shift capacity | Kept; now also summed into a weekly forecast | `factory_calendar_*`, `factory_shift_capacities` |
| Approved production rates, die and billet-diameter compatibility, changeover, maintenance windows, preheating | Present: approved press recipes (rate, recovery, die-change minutes), `fs_press_fits`, die availability windows, maintenance blocks, die preheat standards, all enforced by the slot triggers | Kept | `20261201200100`, slot triggers |
| Alloy/temper compatibility, tool availability | Present (billet spec per profile/die/order, press tools) | Kept | |
| Quench capability, ageing-oven capacity, finishing / cutting / labour capacity | Ovens and lines can carry shift capacity, but no job routing loads them | **Gap.** The forecast lists them as resources; their load is not modelled and they show "not measured" until capacity and routing exist | — |
| Drag-and-drop, finite-capacity allocation, forward scheduling | Present: schedule board, finite free-window search, auto-arrange drafts | Kept | `/production/schedule`, `ap_press_plan` |
| Backward scheduling | Present in Phase 3 preparation deadlines (start minus preparation) | Kept | `20261213600000` |
| Alternative resource selection, maintenance-aware scheduling | Present: alternative press for breakdowns, maintenance blocks refused by the capacity trigger | Kept | `fs_press_alternative` |
| Bottleneck identification, capacity forecasting | Missing | Weekly load against recorded capacity per resource for up to 12 weeks; scheduled kg plus planned jobs without a slot; the highest-loaded measured resource each week is the bottleneck; unmeasured resources are stated, not assumed | `private.aps_load_forecast`, `/production/aps` |
| Material requirements planning, ATP/CTP | Present: weekly MRP; promise estimate from capacity, billet, die and recipe (capable-to-promise) | Kept | `fs4_mrp`, `fs4_promise_estimate` |
| Schedule freezing, manager-approved rescheduling | Released slots were locked; no time fence | Optional frozen horizon (unset until the owner sets it). Inside it a planner submits a move or cancel request; a different manager approves with a note; the slot triggers recheck feasibility; a stale request never applies; managers' direct changes are recorded | `aa_phase5_frozen_schedule`, `schedule_change_requests` |
| Versioned planning scenarios, simulation (§16) | Present: isolated scenarios with share and second-planner acceptance; press down, extra shift, urgent order, delayed receipt | Added die failure, billet shortage and customer delivery-date change | `scenario_simulate` |
| Scenario impact on cost and profitability; outsourced finishing; additional press | Missing | **Gap**: scenarios report delay, lateness and unscheduled kg only | — |
| Configurable optimisation objectives (delivery, utilisation, die/alloy changeover, recovery, contribution per machine-hour, WIP) | Auto-arrange orders by due date and priority, then prefers the same die and alloy | **Not changed**: a configurable objective needs the owner's ranking of objectives (D-13) | `ap6_plan_build` |
| AI schedule accepted only after feasibility check | Every slot write passes the feasibility triggers whatever its source | Kept | slot triggers |
