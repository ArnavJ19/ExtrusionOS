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

## Phase 6 — Foundry and billet intelligence (13 Dec 2026)

| §17–20 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| Foundry lifecycle: scrap request, receipt, weighbridge, segregation, lot assay, alloy release, weighed charge sheet, cast result, dross and reject lots, homogenising run, billet lot identity, scanned issue to press, heat recall | Present across the FS foundry migrations | Kept | `20261201200600` charge ledger and the FS foundry chain |
| Foundry users do not see pricing | Scrap and external metal lots carry purchase `rate`, `base_amount` and `total_amount`; the company-wide read policy lets production, quality and viewer read them through the API. The screens do not show them | **P6-F1 fixed and applied to hosted 14 Dec 2026** (`20261215200000`): the six price columns are no longer granted to `authenticated`; `foundry_aluminium_scrap_authorized` and `foundry_external_aluminium_sources_authorized` carry every column with prices only for owner, admin and accounts. The generic database page and the owner/admin export read those views; record history already marks the fields confidential. Test `tests/p6f1-metal-lot-prices-sql.test.mjs`. All new Phase 6 price tables are readable only by owner, admin and accounts | — |
| Charge-mix recommendation (§18) | Charge sheets predicted chemistry from assays after the charge was chosen; no recommendation | Advisor reads approved limits, assayed available lots, charge materials, element recoveries with assay uncertainty and historical melt loss; a linear program finds the lowest-cost and the most-scrap charges inside the limits narrowed by uncertainty. Lots without an assay or with an incomplete one are listed as not considered. Prices only for owner, admin and accounts; others get the most-scrap plan. It states that spectro tests and quality release decide | `lib/foundry/charge-advisor.ts`, `lib/foundry/linear-program.ts`, `/foundry/charge-advisor` |
| Contamination, operating restrictions | Dross is refused at charge; alloy compatibility checked | The advisor uses the same compatibility rule and excludes dross; a scrap-share ceiling can be set per plan. Contamination beyond the assay (oil, paint, iron inserts) is **not modelled** | — |
| Furnace capacity | Not recorded (no furnace machine type) | **Gap**: charge size is entered per plan | — |
| Actual heat cost (§19) | None. Job costing used billet lot price or a standard billet rate | Heat cost from the posted weighed charge sheet: purchased metal at landed bill value excluding GST (base + freight − discount), master alloy additions at the dated material price, seven conversion costs each with a reference (0 allowed, blank not), reject credit at the melt value, dross credit, irrecoverable loss shown and absorbed, actual cost per kg of accepted billet; fixed once finalised | `foundry_heat_costs`, `/foundry/costing` |
| Standard versus actual, variance | None | Standards per alloy and effective date, proposed by one person and approved by another; variance by metal, additions, conversion and credits only against an approved standard | `foundry_cost_standards` |
| No double counting on remelt | — | A credited reject or dross lot carries one value (`foundry_metal_values`, unique per lot); a heat that remelts it is charged that value; a lot cannot be valued twice; an in-house lot without a value blocks the heat cost until accounts record it once | `tests/phase6-foundry-sql.test.mjs` |
| Billet lot value into job costing | — | **Not linked**: job costing (FS-12) still uses the billet lot price or the standard billet rate. Using the heat's actual cost needs an owner decision on the billet valuation method (D-15) | — |
| Mass conservation and discrepancy workflow (§20) | Metal balance trace, cast-loss review with a different reviewer, count sheets approved by a person other than the counter, variance tasks | Kept; heat costing adds a warning when the cast result's charged kg and the charge sheet plus additions differ, and when output exceeds input | `20261201200900` |

## Phase 7 — Advanced MES and factory digitalization (14 Dec 2026)

| §21–23 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| Execution record per job (§21): order and lines, profile, drawing revision, alloy/temper, press, die, billets and heats, operator, shift, recipe, pushes, pressure and ram speed, conditions, output, rejects, scrap split, downtime, corrections, rework, QC, handoffs | Each piece recorded by its own workflow (push events, measurements, recipe runs, stops, scrap lines, corrections, final QC, finishing, packing); no single view | One read assembles all of it from the existing records (nothing copied) and names what is missing for the job's status, plus the kg not accounted for between billet input, output and scrap | `mes_command('job.record')`, `lib/production/job-record.ts`, `/production/[id]/record` |
| Multi-line jobs, partial production, interrupted runs, shift handovers, controlled corrections, rework | Present: job lines, run segments, press stops, shift handovers, output corrections with reason, rework resolutions | Kept; shown in the record | FS press and quality chain |
| Versioned recipes per profile and press, captured at start, actuals recorded | Present (FS-53) | Kept | `20261201200000` |
| Recipe scope beyond profile + press: die, alloy, temper, billet diameter, quench and heat-treatment requirement | None | Set on a draft by a press manager, frozen once approved; the job record flags a recipe scoped to a different die, alloy, temper or billet diameter | `press_recipe_revisions.applies_*`, trigger `p7_recipe_scope_fixed` |
| Approved limits | Point setpoints only | Optional min/max per numeric setting, only with a named engineering source; the setpoint must lie inside; no default limits anywhere | `press_recipe_limits_need_source`, `private.p7_valid_limits` |
| Deviation analysis and recommendations | Suggested recipe from the best of ≥3 runs | Per setting: runs, mean actual, mean deviation, runs outside approved limits; recovery inside versus outside the limits only with ≥3 runs on each side, stated as a correlation; recovery below the revision's standard | `lib/production/recipe-deviation.ts`, `/production/recipe-control` |
| Recipe maker-checker | The approving manager may be the drafter | **Not changed** (existing fixtures and practice self-approve); owner decision D-17 | — |
| Device kinds (§23) | Weighbridge, platform scale, spectrometer, press PLC, oven, energy meter | Adds tensile tester, hardness tester, digital calliper (calibration required), billet furnace, die oven, packaging scale, each with its own reading validation | `foundry_edge_devices_kind_check` |
| Simulated versus commissioned | Not distinguished | Every device is `not_confirmed` until an owner, admin or factory manager records it as commissioned or simulated with a reference (audited); simulated packets are kept as flagged events and never become weighing or process evidence | `mode`, `foundry_instrument_events.simulated` |
| Connection health, rejected packets | Not recorded | Last packet, last accepted, accepted / repeated / refused counts and the last refusal per device; the instrument API logs refusals with the device credential | `edge_device_health`, `record_instrument_rejection` |
| Device identity, authorization, calibration, timestamps, packet IDs, duplicate prevention, data-quality validation, audit | Present (token digest, calibration window, 7-day clock window, unique packet ID with same-readings replay, per-kind ranges) | Kept | `20261201200800` |
| Local buffering and offline sync | Edge agent retried five times, then dropped the packet | Every packet is written to a disk spool before sending, replayed in order with the same ID after a restart or outage, refusals set aside for review | `scripts/edge/spool.mjs` |
| Protocols | JSON lines on stdin (serial adapter) or TCP | Adds controlled CSV import with deterministic packet IDs and read-only Modbus TCP (functions 3 and 4 only). **OPC UA and MQTT are not built**: they need a vendor client library and a commissioning decision (D-17) | `scripts/edge/*.mjs` |
| Safety | — | ExtrusionOS reads equipment only. No write path to a PLC exists; the Modbus adapter refuses write functions. It does not replace interlocks, emergency stops or safety systems | `tests/phase7-mes-unit.test.mjs` |

## Phase 8 — Quality management and traceability (14 Dec 2026)

| §24–26 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| One material-release decision (§24) | Each movement guard checked its own holds (recall, heat and lot laboratory, in-process and laboratory job holds, containment, finishing receipt, final stock inspection); no single answer | `p8_release_decision` reads all of them over the material's lineage and returns holds, advisories and concessions with the record each comes from. It releases nothing; every guard still runs | `20261215100000`, `/quality/release` |
| Recall precedence | Open quality recall wins over heat-recall release (`20261207210000`) | Kept; a concession never waives a recall | phase 8 SQL test |
| Customer, drawing-revision, supplier-lot and material-identity restrictions | Not present | Opened by owner, admin, quality or factory manager with a reason; lifted only by a different person; enforced at billet allocation, issue and consumption, production start, packing, finished-goods transfer, stock transfer and dispatch over everything made from the restricted record | `a0_p8_guard_*` triggers |
| Concessions | Not present | Request by quality, managers, sales or dispatch manager; approval by owner, admin or quality who is not the requester; one customer; at most 180 days; only for customer or drawing-revision restrictions | `quality_concessions` |
| Nonconformance, rework, heat treatment in the decision | Not consolidated | Shown as advisories (not enforced by a movement guard today); owner decision D-19 whether any becomes a hold | decision `advisories` |
| Genealogy (§25) | Supplier lot → heat → billet → job → finishing → packaging → stock → packed → dispatch → invoice, transformations, rework | Adds heat-treatment batches and customer returns (material), remelted process scrap, suppliers and customers (shown, carry no hold) | `fs_trace_source_edges`, `fs_trace_nodes` |
| Containment from a failed result | Heat chemistry failure opens recalls; failed samples open containment | A descendants read lists every downstream record with its hold count, the dispatches and customers reached; opening a restriction reports the descendant count and notifies quality, factory and dispatch managers | `descendants` command |
| Split, merged, mixed-source, partial, external finishing, rework | Present through the edge sources above | Kept | FS trace chain |
| Customer-owned metal, replacement material | Toll returns and complaint replacements exist as records | **Not linked into the genealogy** (no edge source); left open | — |
| SPC capability (§26) | Cpk from two or more readings, overall sigma, spec limits as the only limits | Individuals-chart control limits from the data; Cp/Cpk (within, MR̄/1.128) and Pp/Ppk (overall) only with ≥ 25 readings, both specification limits, variation, and no reading outside control limits; otherwise a stated reason | `ap8_spc_chart`, `lib/calculations/spc.ts` |
| Defect Pareto, first-pass yield | Not present | Process scrap by category (kg), NCRs by source, first-pass yield from first final inspections; a rate only with ≥ 20 jobs | `/quality/analytics` |
| Control plan, PFMEA, MSA, PPAP, first-article inspection | Not present | Register of revisions with where the controlled copy is held, customer requirement flag, second-person approval, automatic supersession; states that it is not a certification | `/quality/engineering-documents` |
| Drawings, inspection plans, alloy specifications, sampling, laboratory, calibration, NCR, CAPA, complaints, MTC, CoC, recalls | Present (FS quality workstream, AP batches) | Kept; not re-audited in this phase | — |

## Phase 9 — Die engineering and asset intelligence (14 Dec 2026)

| §27–28 capability | Before this phase | Now | Evidence |
| --- | --- | --- | --- |
| Die identity, drawing, supplier, steel, construction (§27) | On the die record (87 columns) and the die detail page | Kept; the passport (`/dies/[id]/passport`) reads it with everything below in one view | `p9_passport` |
| Press, alloy and billet approvals | Free-text `press_compatibility` and `billet_diameter_required_inch` only | Structured approvals by owner, admin, factory manager, production manager or quality, with an optional passed or conditional trial of the same die as evidence; revoked with a reason | `die_engineering_approvals` |
| Trials, corrections, polishing, nitriding, section-weight drift, recovery | Recorded (die trials, corrections, nitriding history, die health metrics, AP batch 6 drift) | Shown in the passport; correction cost only for owner, admin and accounts | phase 9 SQL test |
| Dimensional observations | Trial dimensional status only | Measured value against nominal and tolerance, from a job or trial of the die; out-of-tolerance results feed fitness | `die_dimensional_observations` |
| Die failures | Not recorded as such | Failure mode, press, job, pushes since new at the time; closed with an outcome by engineers; an open failure makes the die unfit | `die_failures` |
| Life, remaining life, development cost, amortization, cost per tonne | Rated life and health score in die health metrics | Remaining life from rated life and good output. Development cost = die cost + corrections up to the first passed trial; straight-line amortization on rated-life output (not applicable to customer-owned dies); cost per tonne = die + corrections + failure repairs + completed work orders over good output. Basis is stated; owner decision D-21 | passport `cost` |
| Fitness and its connections | Die status only | Blocking reasons (status, open failure, critical work order, press/alloy/billet not approved where approvals exist) and advisories (not yet approved, life ≥ 90 %, nitriding due, weight drift, tolerance, open NCRs). Planned jobs in 30 days and open quotations on an unfit die are listed at `/dies/conditions`. **Not enforced** at scheduling or quoting (D-21) | `p9_die_fitness`, `p9_risks` |
| Maintenance work orders (§28) | Calendar schedules, usage-based PM work orders, breakdown logs with spare usage — no common work order for machines and dies | `MWO-00001` work orders on a machine or die from a breakdown, preventive schedule, usage plan, approved condition rule, die service booking or die failure (the source must belong to the asset), with technician assignment, start, spare-part requirements against stock, labour hours at the configured rate, outside cost, completion note; one open work order per source and asset | `maintenance_work_orders`, `/maintenance/work-orders` |
| Spare parts on a work order | Issued only through breakdown spare usage | Listed as requirements with shortage against stock; **stock is not moved** — issuing to non-breakdown work orders is owner decision D-22 | `maintenance_work_order_parts` |
| Condition-based maintenance | Die service thresholds (two-person) for nitriding/correction warnings | Five condition rules (die recovery drop, life used, open die failures, machine breakdowns and same-category breakdowns in 90 days); proposed by an engineer, approved by a different person, one approved rule per condition; breaches listed with evidence and a "Raise work order" action | `maintenance_condition_rules`, `p9_conditions` |
| MTBF, MTTR, repeat faults, recovery trends | Press MTBF/MTTR on running hours in asset performance | Machine MTBF on calendar hours less downtime and MTTR from breakdowns; die pushes per failure; repeat faults with recorded root causes; ten largest recovery drops — each with an evidence flag (< 3 events insufficient, < 6 low) | `/maintenance/reliability` |
| Optimal nitriding intervals | Not present | Per die type, the quarter-point of kg produced between nitridings, rounded to 100 kg, only with ≥ 5 services; limitations stated; "Propose this threshold" opens the existing two-person die service threshold proposal prefilled | `p9_reliability` `intervals` |
| Maintenance cost | Breakdown cost | Breakdown cost plus completed work-order labour and outside cost, shown to owner, admin, accounts and factory manager | phase 9 SQL test |

All Phase 9 tables are closed to every role; `public.die_engineering_command` is the only path and audits every write. Migration `20261215300000`, applied to hosted 14 Dec 2026 (D-23; ledger version 20261214144508; RLS on, tables closed to anon and authenticated, verified). Tests: `tests/phase9-die-sql.test.mjs` (8), `tests/phase9-die-unit.test.mjs` (6).

## Phase 10 — Canonical inventory and warehouse management (14 Dec 2026)

§29–31 were re-audited against the replayed catalog first. Most of what the directive lists already existed; this phase adds no second ledger and no competing write path.

| §29–31 capability | Before this phase (verified) | Now | Evidence |
| --- | --- | --- | --- |
| One inventory authority (§29) | `stock_ledger_accounts` + append-only `stock_movements` hold finished bundles, remnants, billets, spares, packaging, finishing custody, foundry scrap and inventory items; Phase 2 made inventory-item balances provably equal their ledger | Kept. One read places every stock state the directive names (17) against the record and ledger that hold it, with live totals; a by-site matrix of finished bundles by state | `p10_register`, `/inventory/authority` |
| Movement fields: identity, ownership, location, quantity, unit, type, source, actor, time | On every `stock_movements` row (account, owner type/id/dealer, branch, rack, custody position, kg/pieces/metres, unit, movement type, source record, actor, timestamps) | Unchanged | catalog |
| Unauthorized negative stock | Refused by the inventory-item, spare and metal writers; not structural for other accounts | Deferred constraint trigger: at commit an outflow may not leave its ledger account negative (kg or pieces) at its custody position. No authorized-negative path exists (conservative) | `zz_p10_ledger_nonnegative`, phase 10 SQL test |
| Double allocation | Reservation capacity trigger refuses reservations above the bundle | Kept; the integrity scan also reports any bundle whose open reservations exceed it | `over_allocated` |
| Duplicated movements, invalid ownership | Event-sourced legs are unique; direct postings and ownership were not cross-checked | Integrity scan reports possible duplicate postings and a bundle dealer that disagrees with the ledger owner. Report only: correcting either is a stock workflow | `possible_duplicate`, `ownership_mismatch` |
| Ledger drift, unknown position, stale transfers | Packaging and inventory-item reconciliations | Scan adds finished-bundle ledger drift, bundles with no position, transfers in transit over 7 days | `/inventory/authority/integrity` |
| Bundle identity, split, merge, partial consumption, QR reprints, putaway, rack scans, picking, dispatch staging, cycle counts, independent recount, approved adjustments (§30) | All present: `profile_stock_batches` bundle tags, `bundle_transformations`, `profile_stock_consumptions`, `label_print_jobs` (reason required), `stock_workspace_command` putaway/pick with rack scan and scan-identity reuse refused, `scan_dispatch_bundle`, `cycle_counts` with an independent supervisor recount, `cycle_count_adjustments`, `stock_adjustment_requests` | Unchanged | catalog |
| Piece-level identity | No piece table | A piece that must be identified is split into a one-piece bundle with its own tag and label (the existing split); the trace marks single pieces. No parallel piece register was added | trace `single_piece` |
| Measured vs theoretical kg | Bundle kg and weighing captures; theoretical kg not shown beside it | Every bundle shows measured kg and theoretical kg (length x section weight) separately with the variance; outside the profile's weight tolerance (5 % when none is set, D-24) it is flagged for review. Neither figure is overwritten | `/inventory/authority/bundles?state=variance` |
| Om Udyog / retail counter (§31) | Inter-site transfers with a movement document, branch receipts, bundle split, counter sales that post order, dispatch, invoice and gate exit | Retail counter sites designated on existing branches by owner or admin (audited). For any bundle: transfers and receipt, splits into smaller bundles or single pieces, counter sales, invoices and payment, and a kg balance (started + merged in + transformation variance − sold − dispatched − on hand − scrapped = unexplained). A reconciliation list covers every bundle received at a counter. Invoice amounts only for owner, admin, accounts | `/inventory/retail`, `/inventory/retail/[id]`, `p10_trace` |

`public.inventory_retail_sites` is closed to every role; `public.inventory_authority_command` is the only path and audits designation changes. Migration `20261215400000`, applied to hosted 14 Dec 2026 (D-26; ledger version 20261214155434; preflight found no negative ledger position; RLS on, table closed to anon and authenticated, guard deferred and enabled, verified). Tests: `tests/phase10-inventory-sql.test.mjs` (5), `tests/phase10-inventory-unit.test.mjs` (5).

Not done in this phase: counter sales are not restricted to stock at the counter's own site (D-25); dealer stock at dealer premises is read from the dealer ledger owner only; retiring legacy compatibility fields (`profile_stock_batches.location`, `inventory_items.current_stock`) was not attempted because both are still written by existing flows and are already held equal to the ledger.

## Phase 11 — Commercial, financial and costing intelligence (14 Dec 2026)

§32–36 were re-audited against the replayed catalog. Most of §32 and §35 already existed; this phase connects the four authority types that were recorded but not enforced, adds payment releases, a per-order metal register and profit by dimension, over the existing records only.

| §32–36 capability | Before this phase (verified) | Now | Evidence |
| --- | --- | --- | --- |
| Lead → enquiry → quotation → revision → follow-up → validity → outcome → sample → dormant revival (§32) | `leads`, `quote_enquiries`, `quote_revisions`, `quote_followup_*`, `quote_validity_*`, `quote_outcomes`, `sample_*` | Unchanged | catalog |
| Traceable quoted rates with an approved commercial basis | Quote costing lines, `quote_metal_terms` revisions, `price_floors` + `quote_floor_exceptions`, quotation approval through the authority engine | A price below floor is now decided through the authority rules (`price_override`), with a second person above the band | `zz_p11_authority_price_override` |
| Credit control, credit holds | `customer_credit_limits`, `order_credit_holds`, `credit_limit_override` enforced | Unchanged | catalog |
| Metal exposure register (§33) | Company-level `fs4_metal_exposure`, `metal_bookings`, `order_metal_terms` | Per open order: basis (and whether it was recorded), customer acceptance, advance money on account, billets reserved, purchase-order and external bookings, price-protected kg and rate, quoted vs today's reference rate, movement and contribution at risk. The four facts the directive separates are separate fields and notes; none implies another | `p11_metal_register`, `/insights/metal-exposure/register` |
| One costing spine; profit by order, line, customer, salesperson, profile, die, alloy, press, route, segment, business unit (§34) | `fs12_job_costs` (actual vs standard basis, missing evidence, revenue net of credit notes), `/insights/costing/profit` by order/customer/profile/die/press | Contribution, gross (after conversion and die) and net (after an owner-set overhead per good kg) by 12 dimensions over `fs12_job_costs`. Only complete, invoiced jobs count as profit; standard-rate jobs are counted separately; jobs missing evidence are listed with the reasons, never as profit | `p11_profit`, `/insights/costing/profit/by` |
| Financial controls with Tally as the authority (§35) | `bank_statements`, `cash_forecast_*`, `finance_purchase_match_approvals`, `finance_tally_reconciliations`, `tally_export_*`, `accounting_period_locks`, e-invoice/e-way exports, `credit_notes`, `supplier_purchase_bills` | Supplier payments can require an approved, unexpired, single-use payment release (below) | `zz_p11_payment_release` |
| Central approval authority: 11 types, bands, multiple approvers, maker-checker, delegation, versioned rules, no self-approval (§36) | `authority_rules` / `authority_delegations` / append-only `authority_approvals`; 7 types enforced (quote, low-margin quote, expense, purchase order, credit limit, stock adjustment, write-off) | All 11 enforced once a rule is published: discount (at quotation approval), payment (payment release), concession (quality concession approval), price override (floor exception). Rules for every type can be saved. Coverage per type, policy history per type | `fs_authority`, `/settings/authority/coverage` |
| Expiry, rejection reasons, escalation, emergency exceptions | Rules retire with a reason; no expiry or escalation | Payment releases expire after a set number of days (7, D-27), a rejection needs a reason, anything waiting past the escalation time (24 h) is listed, and owner/admin may release an emergency payment for one day that a different person must review | `payment_release_requests`, `p11_coverage` |

`public.payment_release_requests` and `public.commercial_control_settings` are closed to every role; `public.commercial_control_command` is the only path, audits every write and notifies finance roles. With no published rule for a type, every flow behaves exactly as before. Migration `20261215500000`, applied to hosted 14 Dec 2026 (D-30; ledger version 20261214173358; tables closed, command for signed-in staff only, four guards enabled, reads verified). Tests: `tests/phase11-commercial-sql.test.mjs` (5), `tests/phase11-commercial-unit.test.mjs` (5); `tests/fs-batch4-sql.test.mjs` updated now that a discount rule is accepted.

Not done in this phase: discounts on orders and invoices (only quotation discounts are enforced, D-29); net margin stays blank until the owner sets an overhead rate (D-28); concession bands are roles-only because a concession carries no amount (D-28).

## Phase 12 — Autopilot and manufacturing intelligence (14 Dec 2026)

§37–39 were re-audited against hosted and the replayed catalog. The autopilot already exists and runs: 36 scheduled jobs (`private.ap_job_registry`, pg_cron hourly/nightly/morning, every run in `system_job_runs`, all succeeding on hosted), 14 proposal types in `proposals` (decided only by a person; acceptance re-runs the domain action with its checks), 29 typed exceptions in the exception register with owner department, approval, due time and escalation, alerts, owner digests, the morning brief, customer health scores and profitability alerts, and two assistants. No second engine was added.

| §37–39 capability | Before this phase (verified) | Now | Evidence |
| --- | --- | --- | --- |
| One intelligence framework over 15 domains (§37) | Jobs, proposals and exceptions each had their own screens; no single view by business area | One read places every scheduled job (each exactly once), proposal type and exception family in one of 15 domains, with each job's last run and whether it is on time, open proposals, open exceptions and open recommendations | `p12_domains`, `/insights/intelligence` |
| Detect and explain 18 conditions (§38) | Some existed as jobs or proposals (late orders, billet shortage, die service, NCR detection, reminders, customer health) without a common shape | 18 deterministic detectors over current records: delayed orders, billet shortages, unprotected metal, low-margin quotations, abnormal press recovery, rejected weight, energy per kg, die failure trend, downtime, repeated NCRs, stock integrity findings, idle presses, stagnant stock, overdue receivables, broken payment promises, supplier delivery, at-risk customers, overdue handoffs and exceptions | `p12_signals`, `/insights/intelligence/recommendations` |
| The ten fields on every recommendation | Not uniform | Condition, source records (linked), severity, impact, recommended action, responsible department, response time with a due time, authorization requirement, confidence with the uncertainty stated, and the verification that closes it | `p12_catalog`, phase 12 SQL + unit tests |
| Money in recommendations | n/a | Metal, margin, receivable and promise recommendations are returned only to owner, admin and accounts | `MONEY_KINDS` |
| Thresholds | n/a | Owner settings with conservative defaults (D-31), audited | `intelligence_settings` |
| Tenant and role isolation, structured output, input validation, audit history, provider controls (§39) | Assistant role-gated per mode, feature-flagged, every request logged with a hash; external model only for photo transcription by owner/admin/accounts when the company allows it | Governance read: provider configuration (whether a key is configured, never the key), 30-day assistant history by mode/provider/outcome, human review of proposals (and a check that every decided proposal names a person), scheduled job health | `p12_governance`, `/ai/governance` |
| An LLM may not approve payments, write-offs, material release, failed chemistry, concessions, safety overrides or engineering parameters | Each decision has its own deterministic workflow | Governance lists each with the control that holds it and verifies the control exists; a unit test pins the assistant's database calls to four reads/logging calls and refuses any approval, payment, release or write command | `tests/phase12-intelligence-unit.test.mjs` |

`public.intelligence_settings` is closed to every role; `public.intelligence_command` is the only path. Detectors only read: acting on a recommendation happens in the linked workflow under its own checks. Migration `20261215600000`, not applied to hosted (D-32). Review fixes on PR #26: no amount (order value, balances, exposure) is returned to a role outside owner, admin and accounts, whatever the recommendation kind; a payment promise counts only cash received since the promise, as the collections workflow does, so a credit note no longer hides a broken promise. CI install was failing on the TypeScript 7 bump merged to main (peer conflict with `eslint-config-next`); this branch reverts that bump only. Tests: `tests/phase12-intelligence-sql.test.mjs` (5), `tests/phase12-intelligence-unit.test.mjs` (6).

Not done in this phase: recommendations are computed on read and are not stored, so there is no acknowledgement or history of a recommendation (the exception register and proposals keep theirs); supplier delivery risk uses the age of the purchase order because no promised delivery date is recorded; the assistant's answers are not yet labelled with the age of the records they read (the recommendation pages are).

## Phase 13 — UI/UX consolidation: workspaces and control tower (15 Dec 2026)

§40–44 were re-audited against the app. The home page already showed My Work (assigned, unassigned and department queues), the approval inbox, AP-042 approved role navigation, the owner digest and late lines; `/command-center` and `/insights/cockpit` showed owner figures from `fs_kpi` and the FS-38 cockpit; the floor had eight stations with operator PINs and badges, English/Hindi labels, an offline queue with a sync page, QR press labels, help calls, daily checks and incident reports; `/production/workstation` records the press job, billets, stops and output. Nothing was replaced; the new pieces sit on top.

| §40–44 capability | Before this phase (verified) | Now | Evidence |
| --- | --- | --- | --- |
| Every employee sees what needs attention, what is assigned, blocked, overdue, what evidence is missing and the next action (§40) | My Work lists queues by module; no single answer to the six questions; no "next action" | One attention read per workspace: Phase 12 recommendations of the workspace's areas, my open tasks, open exceptions of its departments and job holds, my and my department's overdue tasks, missing evidence (delivered loads without proof of delivery, completed jobs without billet input, heats without a chemistry test), decisions waiting for my role, and one next action (overdue task, then critical/high recommendation, then decisions, then my earliest task). Shown at the top of the dashboard and on each workspace | `p13_attention`, `/workspace/[key]`, `HomeWorkspace` |
| 22 role workspaces (§41) | Role navigation (AP-042) and dashboards by role; no workspace for foundry, tool room, ageing, saw, maintenance, packaging, stores, procurement or retail work | 22 workspaces mapped onto the 15 application roles, each with its purpose, its few tools (filtered by route access) and its station; dealer and customer workspaces are the existing portals. Owner/admin assign a person the workspace of the work they do, so a production-role employee who runs the furnace lands on the furnace workspace; assignment is audited and adds no permission | `p13_workspaces`, `workspace_assignments`, `/workspace`, `/settings/workspaces` |
| Management control tower (§42) | `/command-center` (owner/admin) and the cockpit show KPIs, lists and counts; OEE shows "not measurable" on the KPI page only | 19 metrics, each linked to its records and in an explicit state: measured, measured zero, not recorded, unavailable (the source cannot measure or failed — each source is isolated so one failure never shows as zero) or restricted (money outside owner, admin, accounts). Factory manager sees operations | `p13_control_tower`, `/insights/control-tower` |
| Shop-floor experience (§43) | Large touch targets, QR press and badge scanning, English/Hindi, high contrast, PIN/badge operator accountability on shared devices, offline queue and sync status, help calls, daily checks, press job/billet/stop capture at the workstation | Shift handover is now one tap from every station, in English and Hindi; each operator workspace opens its station first | `components/modules/floor/floor-app.tsx`, `lib/i18n/floor-shop.ts` |
| UI standardization (§44) | Shared page header, empty/error/loading components, review dialog; four tables could push a phone page sideways | Those four tables scroll inside their own box; a test fails any new table without an overflow container; new pages use the standard header, server-side paging and stated empty/error states | `tests/phase13-workspaces-unit.test.mjs` |

`public.workspace_assignments` is closed to every role; `public.workspace_command` is the only path and derives company, person and role from the session. Migration `20261215700000`, not applied to hosted (D-34). Tests: `tests/phase13-workspaces-sql.test.mjs` (4), `tests/phase13-workspaces-unit.test.mjs` (6). Review fixes on PR #27: shipment evidence no longer clears a missing proof of delivery; decisions waiting use the approval inbox's authority predicates.

Not done in this phase: OEE stays "unavailable" until press run/stop time and ideal rates are approved (FS-15); press utilisation is a point-in-time share of presses running, not time-weighted; the workspace attention read does not yet include stores-specific evidence (count sheets without a second counter) or quality-specific evidence (inspections without instrument readings); saved views and print layouts were not changed in this phase; a 375 px browser sweep of every page (AUD-007) still needs the signed-in browser layer.

## Phase 14 — Systems configurator and engineering integration (15 Dec 2026)

§45 was re-audited against the committed configurator and the separate fenestration workstream (D-01); see `04_CONFIGURATOR_ENGINEERING_AUDIT.md`. The committed configurator already covers:
- templates with engineering sign-off;
- cut, glass, beading and hardware lines;
- cut optimization with offcut reuse;
- profile stock reservation;
- costing, quotation and order lines;
- fingerprinted output release with atomic production hand-off;
- PDFs, an SVG elevation and profile-section DXF import.

The advanced engineering items are in the uncommitted fenestration workstream (D-01): engineering model, dimensioned drawings, 3D, sections, hardware placement, DXF export, CAM, installation and warranty. They are not copied here, because a copy would be a second engine for the same records.

| §45 capability | Before this phase (verified) | Now | Evidence |
| --- | --- | --- | --- |
| Configurator output uses the same controlled profiles, materials and commercial records | Lines carried profile, hardware and glass ids, but nothing checked that they still resolved to live, approved, matching master records | One check over every live configuration, 17 findings in four areas. Engineering: unlinked, inactive, unapproved-drawing or drifted profile. Materials: uncontrolled hardware and glass. Manufacturing: no cut list, stale order lines, order without lines, in production without hand-off. Commercial: no quotation, deleted quotation, customer mismatch. | `p14_configuration_findings`, `/systems-configurator/integrity` |
| Integration with the 16 named records | Scattered across pages | One map per configuration: each integration linked, gap, not recorded, or not in this release (owned by D-01) | `p14_integration_map`, `/systems-configurator/projects/[id]/integration` |
| Technical audit of geometry, drawings, DXF, constraints and outputs | Not done as one audit | Optimization conservation tested over 150 deterministic runs; DXF areas, voids, arcs and units verified exactly; finding P14-A2 (per-bar kerf counted twice in the display) recorded for D-01 | `tests/phase14-configurator-unit.test.mjs`, `04` |
| No fabricated engineering certification | n/a | Verified: no structural check or certificate is generated; structural validation is D-01 specification 10 | `04` |

The read is restricted to configurator roles and returns no amount. Company and role come from the session. Migration `20261215800000` creates no table and changes nothing existing. The kg/m drift tolerance is 2 % (D-35). Tests: `tests/phase14-configurator-sql.test.mjs` (4), `tests/phase14-configurator-unit.test.mjs` (4). Review fixes on PR #28 (migration `20261215900000`, read only): a stale order link now means the output changed after the order lines were saved, and "released" now follows the hand-off gate (a ready, current, independently approved snapshot).

Not done in this phase (all D-01): dimensioned 2D engineering drawings, 3D, cross-sections, hardware placement, DXF export, installation documentation, warranty and replacement records, hardware procurement and hardware/glass stock reservation.


## Phase 15 — Security, privacy and enterprise governance (15 Dec 2026)

§46–48 were re-audited across the database, the application and the repository.

**§46 security verification.** The full matrix is in `06_SECURITY_AND_ACCESS_MATRIX.md`.
- The database already had RLS on every table, a fixed search path on every security-definer function, and token checks on the three signed-out functions.
- One gap was found and fixed: the signed-out role still held SELECT, REFERENCES and TRIGGER on most public tables and usage on sequences, and new tables got the same by default. Row-level policies returned it nothing, but the grants are now removed, now and by default (D-38).
- Ten database checks are re-derived from the live catalogue on every call to `/settings/security/verification`, and they also run in the PG17 replay contract.
- A static test checks the application side:
  - every API route authorizes on the server;
  - no client module reaches the service-role key;
  - CSP, the same-origin check and headers apply;
  - signatures compare in constant time.

**§47 repository security.** See `05_REPOSITORY_SECURITY_REPORT.md`.
- The repository is still public. GitHub secret scanning and push protection are on, with 0 alerts.
- `scripts/security/scan-repository.mjs` scanned 4,905 tracked files and 252 commits on every ref and found no credential. Values are never printed.
- 1,144 evidence files, 144 audit-output files and 7 root logs need a retention decision. Visibility, the `main` ruleset and retention are owner decisions (D-40). Nothing was changed on GitHub.

**§48 auditability.** `private.p15_audit_catalog()` lists 86 consequential manufacturing, inventory, approval and financial tables. Each is now either:
- append-only by a guard trigger, where a correction is a new record; or
- history-traced: every insert, change and delete is written to `audit_logs_enterprise` with the previous and new values, actor, role, module and time.

How the gaps were closed:
- 47 tables that had neither gained the existing generic history trigger (`private.audit_row_change`).
- Two write-once evidence tables without a row id became append-only.

The audit trail itself refuses edits. Coverage per table, including actor, reason, event and recorded time, is at `/settings/security/audit-coverage` (D-39).

**Migration and tests.** Migration `20261216100000` creates no table and changes no row. Tests: `tests/phase15-security-sql.test.mjs` (4), `tests/phase15-security-unit.test.mjs` (5).


## Phase 16 — Performance, reliability and observability (15 Dec 2026)

**§49 performance.** The hosted catalogue and statement statistics were audited; findings and measurements are in `09_PERFORMANCE_BENCHMARKS.md`. Migration `20261216200000` makes four changes:
- **Row-level policies.** 711 of 1,002 policies called the session helpers once per row, because security-definer functions cannot be inlined. All policies now read them once per statement. The rows visible are identical, and the local benchmark drops from 2,024 ms to 9 ms on 50,000 rows.
- **Foreign-key indexes.** Foreign keys pointing at business records now have indexes (395 on hosted). Keys to the company, staff and auth users are left unindexed by design (D-42).
- **Polling.** Eight floor, press, workstation and label screens stopped polling the server while their tab is hidden, and catch up as soon as they are shown (`lib/hooks/visible-interval.ts`).
- **Structural checks.** The two checks that guard this (`private.p16_performance_checks`) run in the PG17 contract, so a new policy or foreign key that regresses fails the build.

**§50 objectives.** Measured where it can be measured honestly: server time on hosted, plus the local benchmark. The end-to-end p95 under multi-year volume and concurrent users is still open and needs staging. The home "needs attention" list is the measured bottleneck (mean 0.76 s on pilot data), with a remediation recorded.

**§51 observability.** `/settings/system-health` is now the one actionable view for owner and admin:
- 21 signals derived live from their source records, worst first, each linked to where it is fixed:
  - database load, long queries and size;
  - failed, stuck or silent scheduled jobs;
  - overdue and failed event deliveries, and unrecorded events;
  - notification and customer-message backlogs;
  - integration and instrument failures;
  - offline conflicts, hand-off discrepancies and inventory integrity;
  - screen errors and failed server transactions;
  - slow database calls and open incidents.
- `/settings/system-health/latency`: server time per database call.
- `/settings/system-health/incidents`: an incident register (record, contain, resolve with cause and fix), traced in the audit trail.
- Server events (cron runs, delivery runs, audit, rate-limit and sign-in failures) are logged as one JSON line with deployment identity, and sensitive fields are redacted (`lib/observability/log.ts`).
- Release identity stays on `/settings/about`.

No projection is stored, so no signal can drift from its source.

**Migration and tests.** Migration `20261216200000` adds one table (`operational_incidents`) and changes no row. Tests: `tests/phase16-performance-sql.test.mjs` (4) and `tests/phase16-performance-unit.test.mjs` (4); benchmark script `scripts/perf/rls-initplan-benchmark.mjs`.

## Phase 17 — Disaster recovery and business continuity (15 Dec 2026)

§52 was re-audited item by item. The capability register is in `lib/continuity/continuity.ts` and on `/settings/continuity`; the procedures are in `12_DISASTER_RECOVERY_RUNBOOK.md` and `11_MIGRATION_AND_DEPLOYMENT_PLAN.md`.

**Kept, verified in code.** These were already in place:
- offline capture with a durable per-employee queue;
- retry safety by request ID;
- conflicts the employee resolves;
- 15-minute PIN/badge sign-ins on shared floor stations;
- the reconciliation reads;
- the pre-deploy ledger and schema-contract checks.

**Added.**
- **Session expiry.** Queued entries tell the employee to sign in again.
- **Shared devices.** Entries left by another employee are counted, never shown or sent. Floor sign-ins kept alive for over 12 hours are flagged.
- **Encrypted backups.**
  - `scripts/dr/backup-database.mjs`: pg_dump streamed through AES-256-GCM; the manifest holds counts, newest record, migrations, extensions and checksum.
  - `scripts/dr/backup-storage.mjs`: every storage object encrypted, with an encrypted checksum manifest and `--verify`.
- **Restore testing.** `scripts/dr/restore-drill.mjs` restores into an empty local database only, runs 9 checks, and prints the measured RPO and RTO.
- **Migration `20261216300000`.**
  - `continuity_backups` (receipts; no credentials; off-provider copies must be encrypted and carry their checksum).
  - `continuity_drills` (measured RPO/RTO, checks, second-person review). Both registers are append-only and audited.
  - Twelve continuity signals.
  - A runtime compatibility check of the functions the deployed build calls.
- **Pages.** `/settings/continuity`, `/backups` and `/drills`.

**Not met.** The proposed RPO 15 min / RTO 2 h (D-45) is **not demonstrated**:
- the hosted project is on the Supabase Free plan, with no provider backups or point-in-time recovery (D-47);
- no hosted drill has run.

**Evidence.**
- A local PostgreSQL 18.3 drill passed 9/9 checks on the full replayed chain with synthetic rows: RTO 0.5 min (runbook §8).
- Tests: `tests/phase17-continuity-sql.test.mjs` (4) and `tests/phase17-continuity-unit.test.mjs` (8).
- The Phase 17 schema contract is in `sql/fs-schema-contracts.sql`.

## Phase 18 — KPI standardization and management reporting (15 Dec 2026)

**Audit.** Three catalogues defined KPIs, and some figures had two computations:
- `lib/insights/metrics.ts` (`METRICS`, read with `private.kpi_values` through `fs_kpi`, analytics, the control tower, the MIS pack and its PDF);
- the KPI workspace (`KPI_CATALOGUE`, with its own SQL in `get_kpi_workspace`);
- the control tower's metric list.

Four disagreements were found:
- `private.kpi_shipments` counted returned and damaged shipments that every definition excluded.
- Receivables summed negative balances (overpayments).
- The control tower's order profitability could be "measured" with no value when no overhead rate is set.
- The workspace computed ten shared figures separately from `kpi_values`.

**One dictionary.** `lib/kpi/dictionary.ts` defines 88 KPIs across 8 departments. Each one carries the twelve §53 fields: definition, formula, unit, source records, inclusion, exclusion, time basis, business owner, required evidence, missing-data behaviour, calculation version and department. Each also records its engine (where it is computed) and, where it applies, a minimum coverage.
- `private.p18_kpi_dictionary()` mirrors it.
- `docs/final-development/17_KPI_DICTIONARY.md` is generated from it.
- Every `METRICS` key, workspace id and control tower metric maps to one canonical key, or is named as an operational signal. Tests enforce all three mirrors.

**One computation per KPI.** Migration `20261216400000`:
- Corrects the shipment and receivables rules (calculation version P18.1).
- Measures OEE availability (run-segment hours ÷ planned shift hours, less holidays and shutdowns) and performance (actual kg ÷ run hours × standard rate) from the Phase 7 press run segments. Both are reported only when the segments cover at least 95 % of completed kg; below that they show "not reliable: coverage too low", never a number. OEE is reported only when all three factors are measured.
- The KPI workspace now takes its twelve shared figures from the canonical computation.
- The control tower reads the canonical order profitability.
- Adds 29 department KPIs in `private.p18_kpi_values`, read through `public.kpi_command`:
  - Sales: RFQ conversion, quotation turnaround and value, follow-up compliance, retention, lost business.
  - Foundry: cast recovery, chemistry first pass, dross, melting energy, billet cost, unexplained metal.
  - Production: kg per press-hour, schedule adherence, capacity utilisation, breakdown downtime.
  - Quality: first-pass yield, rejection rate, Cpk capability, complaints, rework, NCR closure, heat traceability.
  - Maintenance: MTBF, MTTR, PM compliance, breakdowns, cost.
  - Inventory: count accuracy and variance, turnover, ageing, stockouts, reserved kg.
  - Finance: receivables ageing, collection efficiency, cash-in forecast accuracy, contribution margin, order profitability, contribution per kg, metal exposure.
  - Logistics: loading accuracy, freight per kg, dispatch turnaround, delivery discrepancies.
- Working capital is defined but **not measurable**: finished, billet and work-in-progress stock are not valued at cost.
- Departments follow the role. Money figures are for owner, admin and accounts only.

**Pages.**
- `/insights/kpis/dictionary`: by department and period, with value, status, coverage and version.
- `/insights/kpis/dictionary/[key]`: all twelve fields, the figure, its numerator and denominator, and the older names it replaces.
- `/api/reports/kpi-dictionary/export`: CSV with the same read and formatting as the screen.

**Tests.**
- `tests/phase18-kpi-sql.test.mjs` (4):
  - dictionary access by role, and no KPI fails to compute on the fixture;
  - OEE 25 % × 80 % × 100 % = 20 % from segments; not reliable at 88.9 % coverage; not captured for a press with no calendar;
  - the workspace, `fs_kpi` and the dictionary agree on every shared figure;
  - department figures from source records.
- `tests/phase18-kpi-unit.test.mjs` (10).
- Changed for the corrected semantics: FS-77 (OEE parts without segments are "not captured") and P13 (no control tower metric is unavailable).
- Not fixed here: P9 reliability reads `breakdown_logs.downtime_minutes`, which defaults to 0, before the recorded start and end. The Phase 18 KPIs use start and end first.

## Phase 19 — Exhaustive integration and adversarial testing (15 Dec 2026)

**Approach.** The 50 §54 scenarios were audited against the 3,019 existing tests. Each one is listed in `08_TEST_AND_REGRESSION_REGISTER.md` with its evidence and status: 43 verified, 7 partial with the gap named. New tests closed the gaps that matter most for an extrusion factory: billet allocation under contention, wrong material, chemistry failure before and after issue, interrupted and duplicated posting, and the quantity and money invariants.

**Added.**
- **Native PostgreSQL** (`scripts/verify-phase19-postgres.mjs`, part of `npm run test:postgres`). Independent backends with real row locks:
  - two orders race for one billet, both as a held race and a simultaneous one, and exactly one wins with exact requirement counts;
  - a session killed before commit leaves no allocation and no lock, and the retry succeeds;
  - a duplicate allocation is refused;
  - a wrong-diameter, wrong-alloy or failed-chemistry billet is held;
  - a failing retest after issue opens a heat recall and holds the heat's free billets;
  - another company and the sales role are refused;
  - all invariants hold afterwards.
  - 9/9 checks passed on PostgreSQL 18.3 here.
- **Property-based tests** (`tests/phase19-properties.test.mjs`). Eight fast-check properties, 400 generated cases each, on the calculations behind receipts, invoice settlement, bundling, furnace charge, billet planning, process mass balance and margins. Money is checked in exact paise and kg in grams.
- **Invariant sweep** (`sql/phase19-invariants.sql`). 17 read-only cross-domain invariants, run after the PGlite and native scenarios. On hosted all hold, but hosted has no transactional rows yet.
- **Lifecycle scenarios** (`tests/phase19-scenarios-sql.test.mjs`). Each step runs through the real commands, with the sweep after every step:
  - invoice → part receipt → retry posts once → over-allocation, another company and the wrong role refused with nothing left behind → paid in full;
  - partial production with rejection and a partial shipment;
  - a negative tare refused;
  - proof that the sweep detects a broken record.

**Defects found.**
- **Fixed: a positive requirement could be planned as zero billets.** A property test found it in the full suite: `ceilQuantity` rounded to six decimals before the ceiling, so a requirement below 0.000001 billets planned none. The SQL planners already use `greatest(1, ceil(...))`. Any positive quantity now needs at least one billet; the counterexample is kept as a regression case.
- **Corrected test assumption.** `invoices.balance_due` is generated, so an invariant on it could never fail. It was replaced by checks on the stored paid and credited amounts.

**Open.**
- The 7 partial scenarios: no single quote-to-cash test, urgent insertion into a frozen schedule, an ageing hardness failure, a split-shift partial pack, a hosted backup drill and a rollback drill.
- Browser UI tests were not run here (no Chromium); CI runs them.

## Phase 20 — Factory acceptance and production release (19 Dec 2026)

**Re-audit.** The go-live readiness module (`20261205090000`) averaged role walkthroughs, master data, cutover and six pilot checks into one percentage. Its role list was missing the three manager roles added on 7 Dec. One owner or administrator recorded each result and no one reviewed it.

| §55 item | Result | Evidence |
| --- | --- | --- |
| Mandatory gates, not an average | 27 gates (engineering 6, manufacturing 7, finance 6, factory 8). One open gate blocks its verdict; there is no score. | `20261216500000` `private.p20_gates()`; `tests/phase20-acceptance-unit.test.mjs` |
| Software release and factory acceptance kept apart | `engineering_passed`, `factory_accepted`, `release_authorised`; three verdict cards on `/settings/go-live` | `acceptance_command('status')`; `lib/go-live/acceptance.ts` `verdicts()` |
| Measured from live records | 14 gates read records: security checks, integrity and incidents, functions the build calls, masters, die press approvals, alloy specs, cutover, pricing and payment rules, devices, drills, accounts, walkthroughs | `private.p20_gate_states()`; `tests/phase20-acceptance-sql.test.mjs` |
| No fabricated sign-off | Recorded results need a second owner or admin; they are append-only and audited; credential-like references are refused. Engineering results are bound to the commit the server reports. | `public.acceptance_evidence`; SQL test |
| Departmental accounts | Required roles proposed (D-50). The sales, dispatch and factory manager roles are now counted. | `private.p20_required_roles()`, `private.go_live_roles()` |
| Pages | `/settings/go-live` (gates and setup detail), `/settings/go-live/gates/[key]` (measure, guidance, latest result and review, history 10 a page) | — |

**Defect fixed in the §56 defect review.** Phase 9 reliability took `breakdown_logs.downtime_minutes` ahead of the recorded start and end. The column defaults to 0, so a breakdown whose minutes were not typed counted as no downtime, and MTBF was overstated. `20261216600000` applies the Phase 18 rule: recorded times first, then typed minutes, then open to now. A regression case was added to `tests/phase9-die-sql.test.mjs`.

**§57 documents.** Added `04_WORKFLOW_AND_EVENT_REGISTER.md`, `05_SOP_ENFORCEMENT_REGISTER.md`, `10_FACTORY_ACCEPTANCE_CHECKLIST.md`, `13_EXTERNAL_CONFIGURATION_REGISTER.md` and `15_FINAL_RELEASE_REPORT.md`. Where the directive's number was already in use (04, 05, 10), the earlier document is kept beside the new one.

**Open.** D-50, D-51 (apply after D-41, D-44, D-46) and D-52 (Vercel production has only the three Supabase variables).
