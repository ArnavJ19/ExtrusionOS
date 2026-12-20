# 04 — Workflow and event register (§57)

**As of:** 19 Dec 2026, branch `feat/phase20-release`.

This register lists the operational workflows and the event contract. Each row names the code that holds it; details sit in the documents referenced. Nothing here is new behaviour. It brings together what Phases 3, 4, 5, 8 and 10 verified.

The file number 04 was already used by `04_CONFIGURATOR_ENGINEERING_AUDIT.md` (Phase 14). Both files are kept.

## 1. Order lifecycle (§8)

The order lifecycle orchestration (OLO) is the single workflow engine for an order. It runs from order to closure and creates tasks only for the route that the order actually takes. Full design: `docs/ORDER_LIFECYCLE_ORCHESTRATION.md`, sections A–R.

| Stage group | Authoritative record | Gate that enforces it | Evidence |
| --- | --- | --- | --- |
| Enquiry → quotation → acceptance | `quote_enquiries`, `quotes`, `quote_items` | quotation approval with discount / price-floor authority (P11 guards) | `20261215500000`; `tests/phase11-*` |
| Commercial clearance → release | `orders`, `order_stage_history` | `olo_finance_cleared`; credit holds (`order_credit_holds`) | OLO phases 1–3 |
| Billet and die preparation | `billet_allocations`, `dies` | preparation deadlines `prep_billet_deadline`, `prep_die_deadline`; workflow tasks `billet_allocation`, `die_preparation` | `20261213600000` |
| Extrusion | `production_jobs`, `press_run_segments` | start-readiness (`start_ready`); MES job record (`mes_command`) | `20261214100000` |
| Initial QC → ageing → final QC | `quality_tests`, ageing batches | release decision over every hold (P8); workflow tasks `initial_qc`, `ageing_release`, `ageing_cycle`, `final_qc` | `20261215100000` |
| Finishing / value addition | `finishing_jobs` | `handoff_value_addition`; vendor custody legs in the stock ledger | `20261213700000`, `20261202101000` |
| Packaging → stores | packing lists, `profile_stock_batches` | `fg_transfer`, `fg_receipt`; commit-time ledger guard `zz_p10_ledger_nonnegative` | `20261215400000` |
| Dispatch → gate exit → delivery | `dispatches`, loading sessions | `dispatch_clearance` (finance), `dispatch_intimation`, `handoff_loading_completed`, `delivery_confirmation` | OLO phases 6–7 |
| Invoice → payment → closure | `invoices`, `payments` | `dispatch_invoice`, `payment_followup`, payment releases (P11), `closure_review`, `final_closure` | `20261126100000`, `20261215500000` |

Alternate routes that are handled: QC route, ageing, finishing, mill finish, outsourced billets, remelt, reproduction, complaint and replacement. Workflow kinds in use (32): `ageing_cycle`, `ageing_release`, `ageing_review`, `billet_allocation`, `billet_shortage`, `closure_review`, `complaint_*` (5), `containment`, `delivery_confirmation`, `delivery_discrepancy`, `delivery_followup`, `department`, `die_preparation`, `dispatch_clearance`, `dispatch_intimation`, `dispatch_invoice`, `fg_receipt`, `fg_transfer`, `final_closure`, `final_qc`, `initial_qc`, `payment_followup`, `priority_approval`, `remelt_approval`, `remelt_receipt`, `reproduction`, `status`, `task_cycle`.

## 2. Department handoffs (§9) and task lifecycle (§11)

See `10_DEPARTMENT_HANDOFF_MATRIX.md`. All 24 handoffs are listed there with what raises each one: 21 already existed and 3 were added in Phase 3. One gap remains: a received customer PO is not a document with its own state (D-09). The task lifecycle is also verified there: assignment, acknowledgement, evidence, verification by the source record, escalation, supersession and no duplicate tasks.

## 3. Event contract (§12)

| Element | Contract | Where |
| --- | --- | --- |
| Emit | `private.fs_emit(company, type, entity_type, entity_id, label, summary, payload, dedupe_key, …)` writes `domain_events` in the business transaction | `20261129100000`, `20261213500000` |
| Identity | `dedupe_key` is unique per company. A retry with the same key does not create a second event. | `domain_events` unique index |
| Version, correlation, causation | `event_version`, `correlation_id` (the business flow), `causation_id` (the event that caused this one) | `20261213500000` |
| Failure isolation | If an emit fails, the error is recorded in `domain_event_emit_errors` and the business change still commits. Stock, holds, money and authorisation never depend on an event. | Phase 3 |
| Re-emission | A scheduled scan re-emits failed emits with the same dedupe key | `20261213500000` |
| Delivery | Notifications subscriber (`private.fs_sub_notifications`), with delivery history, retry with backoff, a dead letter after 5 attempts and an audited manual retry | `20261129100000` |
| Observability | Event backlog and delivery age appear on `/settings/system-health` (P16 signals). The event-delivery cadence is open (D-43). | `20261216200000` |

Event types emitted today: `approval.requested`, `brief.ready`, `die.due_for_nitriding`, `die.ready`, `dispatch.gated_out`, `inspection.failed`, `invoice.issued`, `invoice.overdue`, `job.completed`, `machine.breakdown`, `order.confirmed`, `payment.received`, `quote.sent`.

## 4. Exceptions and alerts

The exception register (§37) and the alert matrix (§41) are in `docs/ORDER_LIFECYCLE_ORCHESTRATION.md` §R. Every exception has an accountable owner: the routing set on `/settings/orchestration` resolves each department to roles.

## 5. Planning workflow (§14–17)

The frozen schedule, manager-approved reschedule requests, the capacity forecast and scenarios are described in `07_IMPLEMENTATION_PROGRESS.md` Phase 5 (`20261213900000`, `/production/aps`). Policy is open: D-13.

## 6. Go-live workflow (§55)

1. An owner or administrator records a gate result on `/settings/go-live/gates/[key]`.
2. A different owner or administrator confirms or disputes it.
3. Production release is authorised only when all 27 gates pass.

See `10_FACTORY_ACCEPTANCE_CHECKLIST.md`.
