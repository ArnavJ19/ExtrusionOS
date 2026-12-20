# 10 — Factory acceptance checklist (§55, §57)

**As of:** 19 Dec 2026, branch `feat/phase20-release`. Migration `20261216500000` (not applied to hosted, D-51).

The live checklist is `/settings/go-live` (owner and admin). It reads `public.acceptance_command('status')`. This document lists the same 27 gates, says what passes each one, and records their state today.

The file number 10 was already used by `10_DEPARTMENT_HANDOFF_MATRIX.md` (Phase 3). Both files are kept.

## Rules

- **Every gate is mandatory.** No average is taken. Production release is authorised only when all 27 gates pass.
- **Two verdicts, kept apart.** *Software release* means the 6 engineering gates. *Factory acceptance* means the 21 manufacturing, finance and factory gates.
- **Measured** gates read live records, and fixing those records is the only way to pass them. **Recorded** gates need a result from an owner or administrator, and a **different** owner or administrator must confirm it. A result that is disputed, failed or unreviewed blocks the gate.
- **Engineering results name the 40-character commit they verified.** They count only for the build that reports that commit (`VERCEL_GIT_COMMIT_SHA`). A new deployment needs new results.
- "Not applicable" is accepted only for `fin_tally`, `fin_gst`, `fac_equipment` and `fac_qr`, with the reason, and it still needs confirmation.
- Results are append-only and in the audit trail. Nothing is recorded on anyone's behalf. With no evidence, a gate stays open.

## Gates

State today means hosted Supabase on 19 Dec 2026: 1 company, 2 staff accounts, 0 orders. Migrations up to Phase 14 are applied. Phases 15–20 are not.

### Engineering (software release)

| Gate | Basis | Passes when | Today |
| --- | --- | --- | --- |
| `eng_release_gates` | recorded, per commit | CI for the release commit: lint, typecheck, unit, PGlite, browser, build and first-load budget all green | Open. The stacked PRs #29–#33 are green in CI; the release commit (main after merge) has not run yet |
| `eng_native_postgres` | recorded, per commit | `npm run test:postgres` on PG17 for the commit, with the Phase 19 verifier | Open (CI job green on #33) |
| `eng_database_contracts` | recorded, per commit | database-contracts job: replay, `sql/database-contracts.sql`, types without drift | Open (CI job green on #33) |
| `eng_migration_reconciliation` | measured + recorded | No function this build calls is missing, plus the ledger and schema-contract output against hosted | **Fails**: Phases 15–20 not applied (D-41, D-44, D-46, D-49, D-51) |
| `eng_security_review` | measured + recorded | `private.p15_security_checks()` has no failing check, plus the repository scan and the reviewed findings | Open: P15 not applied; repository public with no `main` ruleset (D-40) |
| `eng_integrity_defects` | measured + recorded | No critical inventory-integrity finding and no unresolved critical incident, plus `sql/phase19-invariants.sql` on hosted | Open |

### Manufacturing

| Gate | Basis | Passes when | Today |
| --- | --- | --- | --- |
| `mfg_profile_master` | measured + recorded | Every active profile has a section weight and a drawing; signed master review | Open: no master data on hosted |
| `mfg_die_compatibility` | measured | Every active die is mapped to an active profile and has a current press approval | Open |
| `mfg_alloy_specifications` | measured | Every alloy in use has approved chemistry limits | Open |
| `mfg_opening_stock` | measured + recorded | Signed cutover plan with the accounting lock; physical count reconciled | Open |
| `mfg_genealogy` | recorded | Trace test, backward and forward | Open |
| `mfg_hold_recall` | recorded | Hold-and-recall drill | Open |
| `mfg_workflows` | recorded | Production and foundry heads accept the floor workflows | Open |

### Finance

| Gate | Basis | Passes when | Today |
| --- | --- | --- | --- |
| `fin_pricing_policies` | measured + recorded | An approved pricing rule is in effect (approver ≠ author); owner-approved price list | Open |
| `fin_opening_balances` | measured + recorded | Signed cutover; trial balance and ledgers reconciled | Open |
| `fin_tally` | recorded (n/a allowed) | One month of vouchers round-trips to Tally with a matching trial balance | Open |
| `fin_payment_controls` | measured + recorded | A payment authority rule is published; release tests passed | Open: no authority rule on hosted |
| `fin_dispatch_clearance` | recorded | Credit hold, unpaid advance and quality hold each refuse a dispatch until cleared | Open |
| `fin_gst` | recorded (n/a allowed) | GST sandbox IRN and EWB acceptance | Open: no GST provider configured (`13`) |

### Factory implementation

| Gate | Basis | Passes when | Today |
| --- | --- | --- | --- |
| `fac_accounts` | measured | Each of owner, admin, sales, accounts, production_manager, production, quality, inventory_manager and dispatch has an active account (D-50) | Open: 2 accounts |
| `fac_walkthroughs` | measured | A passed walkthrough for every required role and every role in use | Open |
| `fac_training` | recorded | Training register | Open |
| `fac_equipment` | measured + recorded (n/a allowed) | Every enabled device is commissioned and in calibration; commissioning records | Open |
| `fac_offline` | measured | A passed floor-outage drill confirmed by a second person in the last 365 days | Open |
| `fac_qr` | recorded (n/a allowed) | Labels printed and scanned at each station | Open |
| `fac_parallel_run` | recorded | Signed reconciliation of stock, metal and cash for the parallel period | Open |
| `fac_backup_drill` | measured | A passed database restore drill confirmed by a second person in the last 90 days | Open: no hosted backup or drill (D-47) |

## Where each gate's evidence comes from

| Evidence | Produced by |
| --- | --- |
| Restore and outage drills | `/settings/continuity/drills`, `scripts/dr/` (`12_DISASTER_RECOVERY_RUNBOOK.md`) |
| Role walkthroughs | `/settings/go-live#walkthroughs` (setup detail) |
| Cutover sign-off | `/settings/data/cutover` |
| Security checks | `/settings/security/verification` |
| Integrity scan | `/inventory/authority/integrity` |
| Device mode and calibration | `/foundry/instruments` (`mes_command` device mode) |
