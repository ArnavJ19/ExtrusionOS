# Core pilot acceptance

## Scope and verdicts

This checklist applies to the isolated core candidate recorded in [the implementation register](./CORE_PILOT_IMPLEMENTATION.md). It excludes advanced fenestration engineering and manufacturing. The package is local verification evidence only; it has not been deployed or connected to Omalco's hosted system.

Keep these decisions separate:

| Decision | Meaning | Current status |
| --- | --- | --- |
| Software implementation | Required core behavior and its controls are present in the reviewed source package. | Partial; the integration register describes the implemented boundary and remaining findings. |
| Software locally verified | The exact candidate passes all application, database, security, integrity and contract checks. | Pending. The 554 candidate passed manifest/checksums, full isolated replay, 98 focused cases, lint/type check and 1,544 unit cases. The aggregate, browser, build and native gates remain open. The 551 candidate passed 2,318 broad database cases. |
| Isolated staging verified | A dedicated staging deployment and role accounts pass real sign-in, storage, migration and workflow checks. | Pending; no isolated hosted staging run is included here. |
| Factory pilot ready | All six engineering gates and all 21 manufacturing, finance and factory gates pass with the required independent review. | Not ready; the Phase 20 acceptance evidence has not been recorded for this candidate. |
| Factory pilot accepted | Omalco owners approve the measured parallel run and controlled live pilot. | Pending factory execution and sign-off. |
| Production system-of-record approved | The owner authorizes replacing the existing source of truth after reconciliation and rollback acceptance. | Not authorized or evidenced. |

Synthetic tests can establish software behavior. They cannot pass a measured or recorded gate that requires Omalco master data, staff, equipment, approvals, accounting, a physical drill or a second person. Phase 20's acceptance mechanism is append-only: an owner or admin records evidence, then a different owner or admin confirms it. This applies to every gate with a recorded part, which stays open without that record and independent confirmation. A gate that the system only measures takes no recorded evidence: the command refuses it, and the gate passes when the measurement does.

## Engineering gates

These are the six engineering gates from private.p20_gates() and [the Phase 20 checklist](../final-development/10_FACTORY_ACCEPTANCE_CHECKLIST.md). Current frozen source is consolidated-v8, 5,001 paths and 554 migrations, aggregate manifest `e490aad373b185eb96faee32da2877b0b20bfb1f6b57393825ed9d87d90172a0`. The 554 migration files match v7 exactly. V8 adds selected reviewed test, type and document replacements and its literal aggregate finished with three failures. Earlier source results are individually recorded in the verification, security and migration registers.

| Gate | Evidence required | Current status |
| --- | --- | --- |
| eng_release_gates | Exact commit's lint, typecheck, unit, database, browser, build and first-load budget all pass. | Pending. The 554-migration v7 candidate passed lint/typecheck and 1,544 unit cases with locally installed dependencies. Literal v8 aggregate completed 4,608/4,611, three failures, zero cancelled/skipped. Two local fixture-load timeouts and one guarded custody opening fixture failure require focused confirmation. The copied dependency tree has `react-hook-form@7.75.0`, inconsistent with locked 7.92.0; separate clean installation subsequently passed npm ls and locked retest remains required. Earlier 551 broad database (2,318/2,318), build and budget results are historical evidence. |
| eng_native_postgres | PostgreSQL 17 replay, concurrency and Phase 19 verifier pass for the candidate. | Pending full gate. Earlier isolated PG17 replay and security/concurrency batches passed; supplemental PG18 verification gives separate local evidence. Latest native version-approved checks and the targeted finance close/post race are required. |
| eng_database_contracts | Replay, security/schema contracts and generated types match the migration chain. | Pending. Exact 554 synthetic replay passed. Earlier native schema/security contracts passed; exact latest native contracts and generated contract parity remain outstanding. |
| eng_migration_reconciliation | Every function the build calls, candidate ledger/checksums reconcile, and hosted schema compatibility is demonstrated. | Pending. All 554 selected migration checksums and 5,001 source file hashes verified. No current hosted ledger or schema check was performed. The mixed root has conflicting migration history outside this source selection. |
| eng_security_review | Candidate security checks, repository scan and reviewed findings pass against the release package. | Pending. SQL role/security matrices and native evidence establish selected earlier-candidate boundaries. Latest candidate, actual sign-in and Storage object checks remain. |
| eng_integrity_defects | No critical inventory-integrity finding or unresolved critical incident; Phase 19 invariants pass. | Pending. Isolated commercial, held-slot and finishing custody defects reproduced and passed targeted repair regressions. Latest consolidated checks, explicit finance close/post concurrency, and actual factory physical and finance reconciliation remain. |

## Manufacturing gates

| Gate | Required acceptance evidence | Current status |
| --- | --- | --- |
| mfg_profile_master | Active profiles have approved section weight and drawing; signed master review. | Pending Omalco masters and review. |
| mfg_die_compatibility | Active dies map to active profiles and have current press approvals. | Pending actual die and press approvals. |
| mfg_alloy_specifications | Every alloy in use has approved chemistry limits. | Pending signed specifications. |
| mfg_opening_stock | Signed cutover plan, accounting lock and reconciled physical count. | Pending physical count and finance sign-off. |
| mfg_genealogy | Accepted forward and backward trace drill. | Pending accepted hold-lot drill. |
| mfg_hold_recall | Held lot is stopped and recalled through affected downstream records. | Pending factory drill and sign-off. |
| mfg_workflows | Production and foundry heads accept the operating-floor workflows. | Pending role walkthroughs and acceptance. |

## Finance gates

| Gate | Required acceptance evidence | Current status |
| --- | --- | --- |
| fin_pricing_policies | Owner-approved price list and active approved pricing rule; approver differs from author. Published authority bands that cover every amount for both standard and low-margin quotations; the gate fails while either type has a gap. | Pending owner policy and staff action. |
| fin_opening_balances | Signed cutover; trial balance and ledgers reconcile. | Pending accounting cutover. |
| fin_tally | One month of vouchers round-trips with matching trial balance, or an authorized confirmed not-applicable decision. | Pending Tally reconciliation or authorized exception. |
| fin_payment_controls | Published payment authority and release tests. | Pending published Omalco authority policy and acceptance. |
| fin_dispatch_clearance | Credit hold, unpaid advance and quality hold each block dispatch until cleared. | Pending dedicated staging and department confirmation. |
| fin_gst | GST sandbox IRN and EWB acceptance, or authorized confirmed not-applicable decision. | Pending provider sandbox or authorized exception. No statutory request is made by this local verification. |

## Factory gates

| Gate | Required acceptance evidence | Current status |
| --- | --- | --- |
| fac_accounts | Active owner, admin, sales, accounts, production manager, production, quality, inventory manager and dispatch accounts. | Pending account provisioning and access review. |
| fac_walkthroughs | Passed walkthrough for every required role and every role in use. | Pending role-by-role walkthrough. |
| fac_training | Training register signed by trainees and trainer. | Pending approved training. |
| fac_equipment | Enabled devices commissioned and in calibration, with a confirmed result. A confirmed not-applicable decision covers only the recorded part: the gate still fails while an enabled device is not commissioned or is past calibration, so commission, calibrate or disable that device first. | Pending equipment register, calibration or exception. |
| fac_offline | Floor outage drill passed and independently confirmed within the last 365 days. | Pending physical floor outage drill. |
| fac_qr | Station labels printed and successfully scanned, or authorized confirmed not-applicable decision. | Pending station trial or exception. |
| fac_parallel_run | Signed stock, metal and cash reconciliation over the approved parallel period. | Pending physical and financial parallel run. |
| fac_backup_drill | Database restore drill passed and independently confirmed within the last 90 days. | Pending approved backup destination and restore drill. |

## Entry and exit

Do not start a live or shadow factory pilot until all six engineering gates pass for the exact deployed commit, all 21 factory gates pass or use a specifically allowed confirmed not-applicable status, and the owner approves a named pilot line and order family. Preserve the existing production records as authoritative throughout the parallel run.

Exit the pilot only after the department owners reconcile stock, billet metal, production output, quality status, dispatched quantities, invoices, receipts and the Tally/trial balance for the selected orders. Record all exceptions, training gaps, incidents and recovery evidence. A successful software test or a completed page does not substitute for these records.

The detailed day plan, roles, manual continuity and rollback steps are in the [controlled pilot runbook](./CORE_PILOT_RUNBOOK.md).
