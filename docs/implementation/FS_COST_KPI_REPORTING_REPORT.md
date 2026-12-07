# FS workstream: Cost, KPIs and management reporting

FS-12, FS-38, FS-74, FS-77, FS-123, FS-132, FS-133 (sixth-last workstream in `FABLE_SUGEGSTIONS.md`). Built 2026-11-29 on
`feat/fs-shop-floor-safety`. The source migration was originally named
`20261130100000_fs_cost_kpi_reporting.sql` and was renamed to
`20261130100100_fs_cost_kpi_reporting.sql` during branch integration to avoid a duplicate version.
The hosted ledger contains seven separately recorded `fs_cost_kpi_reporting_part01` through
`part07` migrations. Their exact correspondence to this source file and the migration ledger
reconciliation still require verification; do not replay the file on hosted on this record alone.

On 6 December, FS-133 moved packing-scale readings and FS-65 weight comparisons onto the shared rounding helper. Bundle variance uses the same theoretical weight calculation. It leaves the percentage blank if the theoretical basis rounds to zero. Broader costing, PDF and report calculation reconciliation remains open.

On 6 December, FS-77 added the shared KPI descriptions to Command Center, the owner cockpit and the online MIS. Analytics now puts the net-invoicing definition alongside net billed value. The collections definition covers receipts less refunds. Analytics explains when no quotes or shipments qualify for a rate, and Command Center shows unavailable readings explicitly. The order intake change compares month to date with the entire previous month, as labelled.

Verification for this update covered 45 focused TypeScript and contract tests, 36 SQL and finance checks and a clean replay of 499 migration files. The SQL checks include 19 existing KPI and finance regressions and two invoice-weight tests. The invoice fixture uses a keyed packing line for its goods. A synthetic local Chrome run checked the owner cockpit, MIS and dictionary at 390 px and 1,280 px, including keyboard expansion and tile navigation. The Command Center fixture checked unavailable readings, measured zero and fractional weights. The production build generated all 433 pages and lint reported zero errors and nine warnings.

The repository-wide run stopped after the Autopilot Batch 9 browser fixture stalled on missing exports. The run also reported failures in other workflows and regenerated existing browser screenshots. Hosted deployment and signed-in acceptance remain open.

## 1. Where each item stood and what was done

| FS | Before | Now |
| --- | --- | --- |
| FS-12 costing spine | Not started (only NOV-035 estimate-vs-expense per order) | **Implemented.** `private.fs12_job_costs`: actual cost of every completed job, line by line with its basis — metal at the issued billet lot price (approved billet rate where a lot has none), press hours × press rate (approved conversion rate/kg without press time), energy (FS-123), die cost ÷ rated life (0 for customer-owned), finishing from vendor bill or approved finishing rate, packing material issued at average purchase rate, freight shared by kg, other costs booked to the job (ex GST), less recoverable-scrap credit. A line that cannot be costed is named; only complete jobs enter totals, profit and margin. Profit by order/customer/profile/die/press; estimate-vs-actual (recovery, scrap, kg/press-hour vs profile median, cost/kg per line); standard-recovery suggestion after ten measured runs, applied or dismissed by owner/admin. |
| FS-123 energy → job cost | Not started; reading's production kg and cost/kg were typed in | **Implemented.** Each electricity reading's cost shared between jobs pressed that day by press time (by completed kg without pushes); press-days without a reading use AP-010 shift meters at the electricity rate; production kg computed from completed jobs and shown beside the entered value; unmatched readings reported. |
| FS-77 KPI dictionary | Partial | **Partial.** The dictionary includes measured conversion cost per tonne and net invoicing. The main management screens and online MIS use the shared definitions. Remaining KPI displays and printed figures need review. The press floor calculates OEE per shift. Period-wide OEE in the dictionary and MIS still needs verified shift coverage. |
| FS-132 one KPI path | Implemented (equal by test) | **Strengthened.** Analytics and dashboard snapshots now *read* `private.kpi_values` for every overlapping MTD figure; the brief and MIS pack read it too. |
| FS-38 owner cockpit + brief | Partial (WhatsApp missing; brief used its own SQL) | **Implemented.** Digest metrics come from `kpi_values` (so brief = cockpit = Command Center = analytics = MIS); first line is a ≤280-char WhatsApp line sent by the FS-48 `owner_brief` template; cockpit shows conversion cost/t. |
| FS-74 budgets + MIS pack | Not started | **Implemented.** Monthly budget grid per financial year (5 measures, reason required, append-only history); immutable versioned MIS packs (9 sections + exceptions, each vs budget and last year), issued on the first working day by the `mis.monthly_pack` morning job or on request; screen and PDF print the same rows. |
| FS-133 stray arithmetic | Partial (Codex, on `merge/fable-to-main`) | **Partial — root half done.** All costing/MIS ratios in `lib/calculations/costing.ts` and `lib/reports/mis-pack.ts`; ESLint forbids `Math.round`/`toFixed` in those screens. The repo-wide pass stays with Codex's branch. |

Found and fixed while verifying: costing screens showed recovery from a job-record input (90.91%) where the KPI page says
"not captured" — they now follow the dictionary (issued billets only).

## 2. Files

**Created:** `supabase/migrations/20261130100100_fs_cost_kpi_reporting.sql`; `lib/calculations/costing.ts`; `lib/fs-costing/{commands,destinations}.ts`;
`lib/actions/fs-costing.ts`; `lib/reports/mis-pack.ts`; `lib/pdf/mis-pack-pdf.ts`; `app/api/pdf/mis/[id]/route.ts`; `components/modules/costing/{shared,costing,mis}.tsx`;
`app/(dashboard)/insights/costing/{,database,jobs/[id],profit,variance,rates,energy}/page.tsx`; `app/(dashboard)/insights/mis/{,budget,[id]}/page.tsx`;
`tests/fs-cost-kpi-reporting{,-sql}.test.mjs`; `scripts/lib/fs-cost-kpi-{seed,browser-fixture}.mjs`; `scripts/fs-cost-kpi-capture.mjs`; `docs/evidence/FS_COST_KPI_REPORTING/*`.

**Modified:** `lib/auth/route-permissions.ts`, `lib/jobs/registry.ts`, `lib/insights/metrics.ts`, `docs/KPI_DICTIONARY.md`, `eslint.config.mjs`, `components/modules/intelligence/cockpit.tsx`,
`components/modules/fs-batch4/kpi-values.tsx`, `app/(dashboard)/{analytics,insights,energy,profitability,production/[id]}/page.tsx`,
`tests/{fs-batch4,fs-batch4-sql,autopilot-batch5-sql,nov-batch9,fs-phase4-browser}.test.mjs` (expected changes: conversion cost no longer "not measurable", one more morning job), `docs/implementation/FS_PROGRESS.json`.

## 3. Database and security

New tables (all `company_id`, RLS, no client grants; read/write only via gateways): `job_cost_rates`, `recovery_standard_decisions`*, `budget_targets`,
`budget_target_changes`*, `mis_packs`* (*append-only triggers). Gateways `public.fs_costing` and `public.fs_mis` take company/actor/role from the session:
owner/admin/accounts; standard recovery changes owner/admin only. Wrappers keep the old functions as `private.kpi_values_base`, `private.fs77_analytics_base`,
`private.fs77_dashboard_base`, `private.fs74_previous_job_registry/execute`. Redefined: `private.ap5_digest`, `private.fs4_cockpit`. No drops.

## 4. Checks

| Command | Result |
| --- | --- |
| `node --test tests/fs-cost-kpi-reporting-sql.test.mjs` (PGlite, full chain) | 13/13 |
| `node --test tests/fs-cost-kpi-reporting.test.mjs` | 9/9 |
| Related suites (fs-batch4, fs-phase4, autopilot-batch5/8/10, events, analytics RPC) | pass after the two expected updates |
| `npm run lint` | 0 errors (1 pre-existing warning, `floor/media-capture.tsx`) |
| `npm run typecheck` | pass |
| `npm run build` | pass; 11 new routes |
| `npm test` (4,031 tests) | 4,024 pass on the first run; 3 failures were expected updates (job-registry mirror, migration-order list, brief opens with the WhatsApp line) and are fixed; AP-055 (OneDrive file lock) and the AP-086 input test (timing) pass on rerun; the 7 files re-run green |
| `scripts/fs-cost-kpi-capture.mjs` | 21 screenshots, 23 checks ok, no console errors, no sideways scroll at 390 px |

## 5. Manual checklist (after applying the migration)

- [ ] Accounts: set a press-hour rate per press, the electricity rate and the scrap credit rate on `/insights/costing/rates`.
- [ ] Complete a job with issued billets and pushes; open `/insights/costing/jobs/<id>` and check each line's basis.
- [ ] Enter an electricity reading naming the press code; check its job shares on `/insights/costing/energy`.
- [ ] Enter this financial year's budget; generate this month's MIS pack; download the PDF.
- [ ] Next morning: the brief's yesterday figures equal `/insights/kpis` for yesterday.

## 6. Limitations / follow-up

- In-house cast billets are costed at the approved billet rate until foundry melt cost (charge × metal price) is captured.
- OEE availability/performance remain not measurable until FS-15.
- The repo-wide FS-133 pass lives on Codex's `merge/fable-to-main`.
- WhatsApp brief needs the Meta-approved `exos_owner_brief` template (FS-48 operator step).
