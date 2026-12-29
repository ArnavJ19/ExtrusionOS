# Controlled core pilot runbook

## Purpose and boundary

This is a preparation plan for one representative production line and one representative order family. It is not authorization to deploy, connect hosted services, import real balances, operate equipment, submit statutory documents or replace Omalco's current records. Keep the existing factory system of record authoritative during setup and the parallel run.

Use the [acceptance checklist](./CORE_PILOT_ACCEPTANCE.md) to decide entry. A pilot starts only after the exact deployed build passes all six engineering gates, the required factory gates pass, the owner names the line and order family, and departments approve the working procedures. A test fixture, synthetic screenshot, historical CI result or unreviewed gate does not count as factory acceptance.

## Owner inputs

Before scheduling, obtain and record:

| Owner | Required input |
| --- | --- |
| Pilot sponsor and company owner | Named pilot owner, selected line, order family, dates, business hours, escalation authority, stop authority, and signed acceptance decisions. |
| Sales lead | The included customer and order family, accepted quote terms, customer-facing status/document policy and daily order reconciliation owner. |
| Engineering lead | Approved drawings and revisions, profile weights, alloy and temper, die-to-profile map, press approvals and documented holds for missing data. |
| Production and foundry leads | Shift coverage, approved charge and billet masters, work instructions, manual press/heat logs, handover owner and safe restart authority. |
| Quality lead | Approved chemistry and inspection limits, calibration records, hold and release authority, NCR and recall drill lot, evidence retention. |
| Stores and procurement leads | Vendor and PO sample, receiving/weighment documents, accepted-stock count, custody rules, recount authority and physical reconciliation owner. |
| Accounts lead and owner delegate | Price and approval policy, signed opening balances, payment authority, accounting lock, Tally contact and trial balance reviewer. |
| Dispatch lead | Bundle identity and label process, scale and tolerance, gate process, vehicle/LR evidence, finance and quality clearance, delivery proof. |
| IT or support lead | Isolated staging location, access roster, device list, backup target and key custody, deployment identity, monitoring route and named on-call contacts. |
| Each department owner | Staff roster and roles, training attendance, walkthrough result, approved SOPs, support contact and substitute for every shift. |

Do not substitute generated sample masters for approved company data. Obtain the owner-approved import templates from docs/core-pilot/templates, validate them locally, and sign every real opening count and balance before loading.

## Day plan

All dates and shifts are selected by the pilot owner. The sequence below is relative to the approved start date.

| Day | Work | Exit record |
| --- | --- | --- |
| Preparation | Complete engineering gates; provision isolated staging; confirm backups and restore target; load only approved masters and synthetic validation rows; review role isolation and approval bands. | Gate evidence references the exact candidate and deployment; owner approves data set, operators, schedule, stop authority and rollback contact. |
| Day 1 | Walk through the named order from customer enquiry and quotation through approval, order, planning and procurement. Confirm held states, document versions and customer-safe outputs. | Sales, Engineering, Procurement and Accounts sign their observed results and exceptions. |
| Day 2 | Run receiving, weight evidence, QC hold/release, stock custody, foundry heat and billet genealogy against approved records. | Stores, Foundry and Quality reconcile weighment, quantities, chemistry decisions and lot links. |
| Day 3 | Shadow one complete representative shift on the chosen line. Capture the same authorized operational facts in the existing records and pilot, without issuing machine commands from the software. Include downtime, shift handover and schedule resumption. | Production manager, shift lead and Quality compare job, billet, output, scrap, downtime and hold history at shift end. |
| Day 4 | Shadow finishing, packing, weighing, gate checks, dispatch and delivery confirmation for the selected order family. Use calibrated instruments and actual approved procedures only. | Finishing, Dispatch and Accounts reconcile bundle IDs, custody, net weights, holds and delivery evidence. |
| Day 5 | Reconcile invoices, receipts, bank matching, credit notes or refunds only where approved synthetic or isolated staging transactions are in scope; compare Tally output and trial balance. Run month lock and approved correction paths in staging. | Accounts reviewer signs the transaction list and each ledger difference; no live payment or statutory submission occurs in this local plan. |
| Day 6 | Test controlled outage and recovery, restore drill in an empty isolated database, duplicate submissions, expired sessions, user separation, revoked customer link and support escalation. Review all incidents. | Independent reviewer confirms outage and restore evidence; unresolved incidents keep the pilot stopped. |
| Decision | Review all 27 gates, reconciliation records, training, recovery and exceptions with the owner and department leads. | Written go, continue-shadow, or stop decision with named approvers and timestamp. |

Extend the parallel run if it does not cover the approved representative shift, handover, full order-family path and accounting reconciliation. Set a separate acceptance window with the owner; this plan does not predetermine readiness.

## Parallel-run checklist

For each included transaction, record the same source identity in both systems and compare at the end of the event or shift:

- Customer, quotation revision, approvals, order and manufacturing demand; preserve commercial kg separately from physical kg.
- PO, supplier, weighment, receipt, incoming inspection, accepted and rejected quantities, and stock lot.
- Charge/heat, measured chemistry, billet identity and weight, issue and return, press job, push history, scrap, good output and downtime.
- Finishing handoff, vendor custody, partial receipts, rejected/reworked quantity and released stock.
- Quality sample, hold, NCR, concession or reinspection, release decision and affected genealogy.
- Bundle identity, pieces, scale ticket, tare and net values, reservation, loading scan, finance and quality clearance, gate-out and delivery confirmation.
- Invoice, tax basis, payment receipt, bank reference, credit/refund adjustment, supplier bill, approval, payment and Tally voucher.
- Every manual correction, retry, conflict, approval, refusal, task, audit event and operator handover.

The department reviewer records expected value, observed value, tolerance source, difference, linked evidence and decision. Recount physical discrepancies independently. Do not turn unexplained values into a zero, estimated value or silent adjustment.

## Outage, backup and recovery

Use the existing [Phase 17 recovery runbook](../final-development/12_DISASTER_RECOVERY_RUNBOOK.md) for the tested software procedure and its known provider limitations. This plan requires a company-approved off-provider destination, encrypted database and private-file copies, independent key custody, a fresh empty restore target, ledger and row-count checks, role/RLS checks and a second-person confirmation. The historical local synthetic 9/9 restore is not an Omalco hosted drill.

Before the pilot, the owner approves retention, recovery objectives, responsible operators, key holders and a restore window. Store no keys or connection strings in the acceptance record. Record archive checksum, candidate/build identity, migration count, restore target, start/end times, measured RPO/RTO, validation counts, reviewer and confirmation. Never restore over the existing company database as a test.

During an outage, keep the existing approved paper or system process authoritative. Follow the factory's approved safe manual procedure; defer restricted financial approvals and dispatch decisions unless the owner has separately approved a compliant continuity procedure. When service returns, reconcile queued events and source records in physical order, resolve conflicts with their owners, run the inventory integrity and handoff checks, and document every duplicate, refusal or missing event. Do not send actual equipment commands from this pilot.

## Stop conditions and rollback

Stop pilot activity immediately on any of these conditions:

- Wrong-tenant data or unauthorized personal, cost, margin or supplier-rate disclosure.
- Incorrect stock, billet or custody balance; duplicate movement; inconsistent physical quantity; or missing traceability.
- Incorrect invoice, payment, refund, tax, supplier liability or period posting.
- Quality, credit or approval hold bypass; invalid statutory output; or unapproved payment or concession.
- Unsafe equipment or restart state; missing calibrated evidence; or an operator asked to act without the approved factory procedure.
- Failed backup, restore, reconciliation, authentication, session isolation or outage recovery.
- A critical incident, unexplained discrepancy, unreconciled shift, or unavailable person with authority to resolve it.

On stop, the pilot owner announces the stop to affected shift leads, keeps the existing system of record in service, prevents new pilot transactions, preserves event IDs and evidence, and assigns each unresolved record to an owner. Operators use the pre-approved manual continuity procedure. Support records the candidate identity, timestamps, actors, symptoms and affected records without secrets.

If an application rollback is required, the release operator follows the approved deployment procedure and promotes the known compatible prior application only after checking schema compatibility. Database changes are additive and move forward: never drop tables, delete migration history or restore a backup over an otherwise live system to undo an application issue. Correct an applied migration with a reviewed forward migration. Restore data only through the approved recovery plan after the incident owner authorizes it. Reconcile queued actions and physical movements before any controlled restart.

Restart only after the owner and affected department leads document the cause, prove the blocking control, reconcile all affected balances and identifiers, confirm backup/recovery state, complete focused regression checks and record a new start decision. A stop or rollback does not pass the acceptance gate.

## Support and evidence

Fill in before the first walkthrough:

| Function | Named contact | Alternate | Contact route |
| --- | --- | --- | --- |
| Pilot owner / stop authority | Pending owner input | Pending owner input | Pending owner input |
| Production / shift lead | Pending owner input | Pending owner input | Pending owner input |
| Quality hold / release | Pending owner input | Pending owner input | Pending owner input |
| Accounts / payment and period lock | Pending owner input | Pending owner input | Pending owner input |
| Application and database support | Pending owner input | Pending owner input | Pending owner input |
| Safety and equipment restart authority | Pending owner input | Pending owner input | Pending owner input |

Retain the exact source manifest, build identity, migration ledger evidence, test counts, screenshots, role walkthroughs, training register, master approvals, opening counts, daily comparison sheets, incident log, outage and restore evidence, and signed decision under the approved company evidence policy. Keep synthetic artifacts labelled synthetic and separate from real factory evidence.
